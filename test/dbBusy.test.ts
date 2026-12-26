import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

const file = join(process.cwd(), "prisma", `test-${randomUUID()}.db`);
let db: typeof import("../src/db.js");

beforeAll(async () => {
  process.env.DATABASE_URL = `file:${file}`;
  process.env.MFA_ENCRYPTION_KEY = "0".repeat(64);
  execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });
  db = await import("../src/db.js");
});

afterAll(async () => {
  await db?.prisma.$disconnect();
  for (const end of ["", "-journal", "-wal", "-shm"]) rmSync(file + end, { force: true });
});

it("allonge l'attente sans écraser un réglage existant", () => {
  expect(db.withDbWait("file:/app/data/prod.db")).toBe("file:/app/data/prod.db?socket_timeout=30");
  expect(db.withDbWait("file:./a.db?connection_limit=1")).toBe("file:./a.db?connection_limit=1&socket_timeout=30");
  expect(db.withDbWait("file:./a.db?socket_timeout=5")).toBe("file:./a.db?socket_timeout=5");
});

it("écrit pendant qu'une lecture longue est en cours (mode WAL)", async () => {
  expect(await db.enableWal()).toBe("wal");
  // Lecture ouverte par une autre connexion, comme pendant la sauvegarde.
  // (node:sqlite n'est pas connu de cette version de @types/node : type minimal ici.)
  type Reader = { exec(sql: string): void; close(): void; prepare(sql: string): { get(): unknown } };
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as unknown as { DatabaseSync: new (path: string) => Reader };
  const reader = new DatabaseSync(file);
  const count = () => (reader.prepare("SELECT count(*) AS n FROM User").get() as { n: number }).n;
  reader.exec("BEGIN");
  try {
    expect(count()).toBe(0);
    const start = Date.now();
    await db.prisma.user.create({ data: { prenom: "Test", email: `${randomUUID()}@example.com`, passwordHash: "x" } });
    expect(Date.now() - start).toBeLessThan(3000);
    expect(count()).toBe(0); // la lecture en cours garde une vue cohérente
  } finally {
    reader.exec("COMMIT");
    reader.close();
  }
});

it("la sauvegarde VACUUM INTO contient les dernières écritures", async () => {
  const copy = file.replace(".db", "-copie.db");
  await db.prisma.$executeRawUnsafe(`VACUUM INTO '${copy}'`);
  const c = new PrismaClient({ datasourceUrl: `file:${copy}` });
  expect(await c.user.count()).toBe(await db.prisma.user.count());
  await c.$disconnect();
  rmSync(copy, { force: true });
});

it("réessaie quand la base est occupée, pas pour les autres erreurs", async () => {
  let n = 0;
  const busy = Object.assign(new Error("occupée"), { code: "P1008" });
  expect(await db.retryWhenBusy(async () => { if (++n < 3) throw busy; return "ok"; }, 3, 1)).toBe("ok");
  expect(n).toBe(3);
  n = 0;
  await expect(db.retryWhenBusy(async () => { n++; throw new Error("autre"); }, 3, 1)).rejects.toThrow("autre");
  expect(n).toBe(1);
});

it("n'affiche jamais le détail technique", async () => {
  const { StravaError, syncErrorMessage } = await import("../src/lib/strava.js");
  const raw = new Error("Invalid `prisma.stravaAccount.update()` invocation: The database failed to respond to a query within the configured timeout");
  expect(syncErrorMessage(raw)).toMatch(/occupé/);
  expect(syncErrorMessage(new Error("boum /app/data"))).not.toMatch(/boum/);
  expect(syncErrorMessage(new StravaError("Quota atteint", 429))).toBe("Quota atteint");
});
