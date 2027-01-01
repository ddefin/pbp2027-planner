import { execSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = path.resolve(repoRoot, "prisma/test-suivi.db");
const SITE = "https://lameteoducyclo.fr";

let server: ReturnType<typeof import("../src/server.js").buildServer>;
let prisma: typeof import("../src/db.js").prisma;
let cookies: { moi: string; autre: string };
let ids: { moi: string; autre: string };
let calendrier: string;

function cleanup() {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix);
}

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const points = Array.from({ length: 21 }, (_, i) => [48.5 + i * 0.09, 3, 100, i * 10]);

beforeAll(async () => {
  cleanup();
  process.env.DATABASE_URL = `file:${dbPath}`;
  process.env.MFA_ENCRYPTION_KEY = "44".repeat(32);
  process.env.COOKIE_SECURE = "false";
  execSync("npx prisma migrate deploy", { cwd: repoRoot, stdio: "pipe" });
  const { buildServer } = await import("../src/server.js");
  ({ prisma } = await import("../src/db.js"));
  const { generateOpaqueToken, hashToken } = await import("../src/lib/tokens.js");
  const { SESSION_COOKIE } = await import("../src/lib/session.js");
  server = buildServer();

  const [y, m, d] = day(40).split("-");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([{ Date: `${d}/${m}/${y}`, Distance: 400, Pays: "France", SiteWeb: "", Ville: "Gacé", Departement: "", Region: "", RoadMap: "", Denivele: 0, Contact: "", NomClub: "Club B" }])),
  );
  const { fetchFranceBrmCatalog } = await import("../src/lib/acpCatalog.js");
  calendrier = (await fetchFranceBrmCatalog({ from: "2027-01-01", to: "2027-06-30", distances: [400] }))[0].id;

  const create = async (email: string) => {
    await server.inject({ method: "POST", url: "/api/auth/register", payload: { email, password: "mot-de-passe-de-test-123", prenom: "Test" } });
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const token = generateOpaqueToken();
    await prisma.session.create({ data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 600_000) } });
    return [user.id, `${SESSION_COOKIE}=${token}`];
  };
  const moi = await create("suivi-moi@example.com");
  const autre = await create("suivi-autre@example.com");
  ids = { moi: moi[0], autre: autre[0] };
  cookies = { moi: moi[1], autre: autre[1] };
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma?.$disconnect();
  cleanup();
});

const get = (url: string, cookie?: string, origin?: string) =>
  server.inject({ method: "GET", url: `/api${url}`, headers: { ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) } });

describe("brevets lus par le suivi GPS", () => {
  it("exige la session et n'ouvre la réponse qu'à lameteoducyclo.fr", async () => {
    const none = await get("/suivi/brevets", undefined, SITE);
    expect(none.statusCode).toBe(401);
    expect(none.headers["access-control-allow-origin"]).toBe(SITE); // le 401 doit rester lisible
    const ok = await get("/suivi/brevets", cookies.moi, SITE);
    expect(ok.headers["access-control-allow-credentials"]).toBe("true");
    for (const origin of ["https://evil.example", "http://lameteoducyclo.fr", "https://lameteoducyclo.fr.evil.example", "null"]) {
      expect((await get("/suivi/brevets", cookies.moi, origin)).headers["access-control-allow-origin"]).toBeUndefined();
    }
    expect((await get("/roadbooks", cookies.moi, SITE)).headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("joint au BRM le roadbook du même jour, ses contrôles et le logement", async () => {
    const date = day(20);
    const e = await prisma.brmEvent.create({
      data: {
        userId: ids.moi, distance: 200, date: new Date(`${date}T06:00:00Z`), lieu: "Rambouillet", limiteMinutes: 810,
        dossier: { create: { hebergements: { create: [{ libelle: "Nuit 1", adresse: "1 rue A", lat: 48.6, lon: 3 }, { position: 1, libelle: "Nuit 2", adresse: "2 rue B" }, { position: 2, libelle: "Sans adresse" }] } } },
      },
    });
    await prisma.roadbook.create({
      data: {
        userId: ids.moi, title: "RB 200", classKm: 200, limitMinutes: 810, startAt: new Date(`${date}T05:30:00Z`), distanceKm: 200, fileName: "a.gpx", filePath: "x", pois: "[]",
        points: JSON.stringify(points),
        controls: JSON.stringify([{ name: "Départ", km: 0 }, { name: "Milieu", km: 101.26 }, { name: "Arrivée", km: 200 }]),
      },
    });
    const list = (await get("/suivi/brevets", cookies.moi)).json().brevets;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ key: e.id, distance: 200, date, nom: "Rambouillet", trace: true, hebergements: 2 });
    expect(list[0].heure).toMatch(/^0[67]:30$/);

    const b = (await get(`/suivi/brevets/${e.id}`, cookies.moi)).json().brevet;
    expect(b.controles).toEqual([[101.3, "Milieu"]]);
    expect(b.hebergements).toEqual([{ libelle: "Nuit 1", adresse: "1 rue A", lat: 48.6, lon: 3 }, { libelle: "Nuit 2", adresse: "2 rue B", lat: null, lon: null }]);
    expect(b.km).toBe(200);
    expect(b.points[0]).toEqual([48.5, 3, 0, 100]);

    expect((await get("/suivi/brevets", cookies.autre)).json().brevets).toEqual([]);
    expect((await get(`/suivi/brevets/${e.id}`, cookies.autre)).statusCode).toBe(404);
  });

  it("propose le BRM choisi au calendrier, avec le tracé commun et les contrôles posés dessus", async () => {
    await prisma.brmParticipation.create({ data: { userId: ids.autre, catalogEventId: calendrier, status: "inscrit" } });
    const key = `cat-${calendrier}`;
    expect((await get("/suivi/brevets", cookies.autre)).json().brevets[0]).toMatchObject({ key, distance: 400, date: day(40), trace: false });
    expect((await get(`/suivi/brevets/${key}`, cookies.autre)).json()).toEqual({ error: "no_track" });

    await prisma.catalogTrack.create({
      data: { catalogEventId: calendrier, uploadedByUserId: ids.moi, fileName: "t.gpx", points: JSON.stringify(points.map(([lat, lon, ele, distKm]) => ({ lat, lon, ele, distKm }))) },
    });
    for (const c of [{ kind: "controle", label: "Près", lat: 48.95, lon: 3.001 }, { kind: "controle", label: "Loin", lat: 48.95, lon: 4 }, { kind: "ravito", label: "Ravito", lat: 48.9, lon: 3 }]) {
      await prisma.catalogControlPoint.create({ data: { ...c, catalogEventId: calendrier, createdByUserId: ids.moi } });
    }
    const b = (await get(`/suivi/brevets/${key}`, cookies.autre)).json().brevet;
    expect(b.controles).toEqual([[50, "Près"]]);
  });

  it("rattache un roadbook sans date au seul brevet de sa distance, jamais quand il y en a deux", async () => {
    await prisma.roadbook.create({
      data: {
        userId: ids.autre, title: "RB 400", classKm: 400, limitMinutes: 1620, distanceKm: 200, fileName: "b.gpx", filePath: "x", pois: "[]",
        points: JSON.stringify(points), controls: JSON.stringify([{ name: "CP1", km: 70 }]),
      },
    });
    const key = `cat-${calendrier}`;
    const list = (await get("/suivi/brevets", cookies.autre)).json().brevets;
    expect(list.map((b: { key: string }) => b.key)).toEqual([key]);
    expect((await get(`/suivi/brevets/${key}`, cookies.autre)).json().brevet).toMatchObject({ heure: null, controles: [[70, "CP1"]] });

    await prisma.brmEvent.create({ data: { userId: ids.autre, distance: 400, date: new Date(`${day(50)}T06:00:00Z`), lieu: "Autre 400", limiteMinutes: 1620 } });
    expect((await get(`/suivi/brevets/${key}`, cookies.autre)).json().brevet.controles).toEqual([[50, "Près"]]);
    expect((await get("/suivi/brevets", cookies.autre)).json().brevets).toHaveLength(3);
  });

  it("laisse de côté un brevet passé ou déjà fait", async () => {
    await prisma.brmEvent.createMany({
      data: [
        { userId: ids.moi, distance: 200, date: new Date(`${day(-5)}T06:00:00Z`), lieu: "Passé", limiteMinutes: 810 },
        { userId: ids.moi, distance: 300, date: new Date(`${day(5)}T06:00:00Z`), lieu: "Fait", limiteMinutes: 1200, status: "fait" },
      ],
    });
    expect((await get("/suivi/brevets", cookies.moi)).json().brevets.map((b: { nom: string }) => b.nom)).toEqual(["Rambouillet"]);
  });
});
