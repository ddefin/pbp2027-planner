import { execSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildIcs } from "../src/lib/ics.js";
import { agendaDates } from "../src/shared/agenda.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = path.resolve(repoRoot, "prisma/test-agenda.db");
const PASSWORD = "mot-de-passe-de-test-123";
let server: ReturnType<typeof import("../src/server.js").buildServer>;
let prisma: typeof import("../src/db.js").prisma;

const acp = (Date: string, Distance: number, Ville: string) => ({ Date, Distance, Pays: "France", SiteWeb: "https://club.example/", Ville, Departement: "Yvelines", Region: "", RoadMap: "", Denivele: 1200, Contact: "", NomClub: "Club A" });
const unfold = (s: string) => s.replace(/\r\n /g, "");

function cleanup() {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix);
}

describe("fichier .ics", () => {
  it("compte les jours d'après le délai officiel (fin exclue)", () => {
    const d = (distance: number) => agendaDates({ id: "x", date: "2027-04-30", distance, ville: "V" });
    expect(d(200)).toEqual({ start: "20270430", end: "20270501" });
    expect(d(600).end).toBe("20270502");
    expect(d(1000).end).toBe("20270504");
  });
  it("échappe le texte et coupe les lignes à 75 octets", () => {
    const ics = buildIcs([{ id: "x", date: "2027-04-30", distance: 300, ville: "Évry; été, hiver", club: "É".repeat(90) }]);
    expect(unfold(ics)).toContain("SUMMARY:BRM 300 · Évry\\; été\\, hiver");
    expect(unfold(ics)).toContain("É".repeat(90));
    for (const l of ics.split("\r\n")) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
  });
});

describe("API agenda", () => {
  let cookie: string;
  beforeAll(async () => {
    cleanup();
    process.env.DATABASE_URL = `file:${dbPath}`;
    process.env.MFA_ENCRYPTION_KEY = "66".repeat(32);
    process.env.COOKIE_SECURE = "false";
    execSync("npx prisma migrate deploy", { cwd: repoRoot, stdio: "pipe" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([acp("23/01/2027", 200, "Rambouillet"), acp("10/04/2027", 300, "Rennes"), acp("12/06/2027", 600, "Gacé")]), { status: 200 })));
    server = (await import("../src/server.js")).buildServer();
    ({ prisma } = await import("../src/db.js"));
    const email = "agenda@example.com";
    await server.inject({ method: "POST", url: "/api/auth/register", payload: { email, password: PASSWORD, prenom: "Test" } });
    const res = await server.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: PASSWORD } });
    const raw = res.headers["set-cookie"];
    cookie = (Array.isArray(raw) ? raw[0] : raw)!.split(";")[0];
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await server?.close();
    await prisma?.$disconnect();
    cleanup();
  });
  const call = (method: "GET" | "POST" | "DELETE", url: string, auth = true) => server.inject({ method, url, headers: auth ? { cookie } : {} });

  it("ne contient que les brevets inscrits, suit le statut, et se coupe", async () => {
    expect((await call("GET", "/api/agenda", false)).statusCode).toBe(401);
    expect((await call("GET", "/api/agenda")).json().path).toBeNull();

    const user = await prisma.user.findUniqueOrThrow({ where: { email: "agenda@example.com" } });
    const { events } = (await call("GET", "/api/brm/catalog")).json() as { events: { id: string; ville: string }[] };
    const id = (ville: string) => events.find((e) => e.ville === ville)!.id;
    await prisma.brmParticipation.createMany({ data: [
      { userId: user.id, catalogEventId: id("Rambouillet"), status: "inscrit" },
      { userId: user.id, catalogEventId: id("Rennes"), status: "prevu" },
      { userId: user.id, catalogEventId: id("Gacé"), status: "prevu" },
    ] });
    await prisma.brmDossier.create({ data: { userId: user.id, catalogEventId: id("Gacé"), inscriptionStatut: "confirme", inscriptionNumero: "SECRET-42" } });

    const { path: url } = (await call("POST", "/api/agenda")).json();
    const feed = await call("GET", url, false);
    expect(feed.statusCode).toBe(200);
    expect(feed.headers["content-type"]).toContain("text/calendar");
    expect(feed.body).toContain("Rambouillet");
    expect(feed.body).toContain("Gacé"); // inscrit d'après le dossier
    expect(feed.body).not.toContain("Rennes");
    expect(feed.body).not.toContain("SECRET-42");

    await prisma.brmParticipation.updateMany({ where: { userId: user.id, catalogEventId: id("Rennes") }, data: { status: "inscrit" } });
    expect((await call("GET", url, false)).body).toContain("Rennes");

    // Calendrier ACP en panne : erreur, jamais un agenda vide qui effacerait les brevets.
    vi.mocked(fetch).mockResolvedValueOnce(new Response("down", { status: 503 }));
    expect((await call("GET", url, false)).statusCode).toBe(503);

    const { path: renewed } = (await call("POST", "/api/agenda")).json();
    expect((await call("GET", url, false)).statusCode).toBe(404);
    expect((await call("GET", renewed, false)).statusCode).toBe(200);
    await call("DELETE", "/api/agenda");
    expect((await call("GET", renewed, false)).statusCode).toBe(404);

    const one = await call("GET", `/api/agenda/brm/${id("Gacé")}.ics`, false);
    expect(one.body.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect((await call("GET", "/api/agenda/brm/0000000000000000.ics", false)).statusCode).toBe(404);
  });
});
