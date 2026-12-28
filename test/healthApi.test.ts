import { execSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = path.resolve(repoRoot, "prisma/test-health.db");
const PASSWORD = "mot-de-passe-de-test-123";
let server: ReturnType<typeof import("../src/server.js").buildServer>;
let prisma: typeof import("../src/db.js").prisma;

function cleanup() {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix);
}

async function login(email: string) {
  await server.inject({ method: "POST", url: "/api/auth/register", payload: { email, password: PASSWORD, prenom: "Test" } });
  const res = await server.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: PASSWORD } });
  const raw = res.headers["set-cookie"];
  return (Array.isArray(raw) ? raw[0] : raw)!.split(";")[0];
}

describe("API objectif, menus et sommeil", () => {
  beforeAll(async () => {
    cleanup();
    process.env.DATABASE_URL = `file:${dbPath}`;
    process.env.MFA_ENCRYPTION_KEY = "66".repeat(32);
    process.env.COOKIE_SECURE = "false";
    execSync("npx prisma migrate deploy", { cwd: repoRoot, stdio: "pipe" });
    server = (await import("../src/server.js")).buildServer();
    ({ prisma } = await import("../src/db.js"));
  });
  afterAll(async () => {
    await server?.close();
    await prisma?.$disconnect();
    cleanup();
  });

  it("exige une session", async () => {
    expect((await server.inject({ method: "GET", url: "/api/health-plan" })).statusCode).toBe(401);
    expect((await server.inject({ method: "POST", url: "/api/health-plan/sleep-key" })).statusCode).toBe(401);
  });

  it("reçoit une nuit avec la clé, chacun ne voit que les siennes, et tout s'efface", async () => {
    const [a, b] = [await login("a@example.com"), await login("b@example.com")];
    const { token } = (await server.inject({ method: "POST", url: "/api/health-plan/sleep-key", headers: { cookie: a } })).json();
    const now = Date.now();
    const samples = `${new Date(now - 8 * 3_600_000).toISOString()};${new Date(now - 3_600_000).toISOString()};Core`;
    const send = (key: string) => server.inject({ method: "POST", url: "/api/health-plan/sleep", headers: { authorization: `Bearer ${key}` }, payload: { samples } });
    expect((await send("mauvaise-cle")).statusCode).toBe(401);
    expect((await send(token)).json().asleep).toBe(420);
    expect((await send(token)).statusCode).toBe(200); // renvoi : même nuit, pas de doublon

    const mine = (await server.inject({ method: "GET", url: "/api/health-plan", headers: { cookie: a } })).json();
    expect(mine.days).toHaveLength(7);
    expect(mine.nights).toHaveLength(1);
    expect((await server.inject({ method: "GET", url: "/api/health-plan", headers: { cookie: b } })).json().nights).toHaveLength(0);

    await server.inject({ method: "DELETE", url: "/api/health-plan/sleep", headers: { cookie: a } });
    expect((await send(token)).statusCode).toBe(401);
  });

  it("refuse un objectif sans pesée ou hors bornes", async () => {
    const cookie = await login("c@example.com");
    const put = (payload: object) => server.inject({ method: "PUT", url: "/api/health-plan/goal", headers: { cookie }, payload });
    expect((await put({ targetKg: 76, heightCm: 180, weeklyKg: 2 })).statusCode).toBe(400);
    expect((await put({ targetKg: 76, heightCm: 180, weeklyKg: 0.3 })).statusCode).toBe(409);
  });
});
