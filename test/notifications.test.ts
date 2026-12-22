import { execSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const dbPath = path.resolve(repoRoot, "prisma/test-notifications.db");
const PASSWORD = "mot-de-passe-de-test-123";

let buildServer: typeof import("../src/server.js").buildServer;
let prisma: typeof import("../src/db.js").prisma;

function cleanup() {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix);
}

beforeAll(async () => {
  cleanup();
  process.env.DATABASE_URL = `file:${dbPath}`;
  process.env.MFA_ENCRYPTION_KEY = "e5".repeat(32);
  process.env.COOKIE_SECURE = "false";
  execSync("npx prisma migrate deploy", { cwd: repoRoot, stdio: "pipe" });
  ({ buildServer } = await import("../src/server.js"));
  ({ prisma } = await import("../src/db.js"));
});

afterAll(async () => {
  await prisma?.$disconnect();
  cleanup();
});

describe("Notifications : effacer", () => {
  let server: ReturnType<typeof buildServer>;
  const cookieOf = (raw: string | string[] | undefined) => (Array.isArray(raw) ? raw[0] : raw!).split(";")[0];
  async function account(email: string) {
    await server.inject({ method: "POST", url: "/api/auth/register", payload: { email, password: PASSWORD, prenom: "Test" } });
    return cookieOf((await server.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: PASSWORD } })).headers["set-cookie"]);
  }
  const list = async (cookie: string) => (await server.inject({ method: "GET", url: "/api/notifications", headers: { cookie } })).json();

  beforeAll(() => {
    server = buildServer();
  });

  it("efface une notification, puis toutes ; jamais celles d'un autre compte", async () => {
    const a = await account("notif-a@example.com");
    const b = await account("notif-b@example.com");
    const userA = await prisma.user.findUniqueOrThrow({ where: { email: "notif-a@example.com" } });
    const userB = await prisma.user.findUniqueOrThrow({ where: { email: "notif-b@example.com" } });
    for (const m of ["un", "deux", "trois"]) await prisma.notification.create({ data: { userId: userA.id, kind: "test", message: m } });
    const autre = await prisma.notification.create({ data: { userId: userB.id, kind: "test", message: "à B" } });

    const avant = await list(a);
    expect(avant.notifications).toHaveLength(3);
    expect(avant.unreadCount).toBe(3);

    const cible = avant.notifications[0].id as string;
    expect((await server.inject({ method: "DELETE", url: `/api/notifications/${cible}` })).statusCode).toBe(401);
    expect((await server.inject({ method: "DELETE", url: `/api/notifications/${autre.id}`, headers: { cookie: a } })).statusCode).toBe(404);
    expect((await server.inject({ method: "DELETE", url: `/api/notifications/${cible}`, headers: { cookie: a } })).statusCode).toBe(204);
    expect((await server.inject({ method: "DELETE", url: `/api/notifications/${cible}`, headers: { cookie: a } })).statusCode).toBe(404);
    const apres = await list(a);
    expect(apres.notifications).toHaveLength(2);
    expect(apres.unreadCount).toBe(2);

    expect((await server.inject({ method: "DELETE", url: "/api/notifications", headers: { cookie: a } })).statusCode).toBe(204);
    expect((await list(a)).notifications).toHaveLength(0);
    expect((await list(b)).notifications).toHaveLength(1); // B garde la sienne
  });
});
