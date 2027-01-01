import { execSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = path.resolve(repoRoot, "prisma/test-tracker.db");
const CHANNEL = "-1008888888888";
const LINK = "https://lameteoducyclo.fr/suivi.html#c=AbCdEf0123456789_-AbCd";

let prisma: typeof import("../src/db.js").prisma;
let lib: typeof import("../src/lib/trackerCheckins.js");
let alerts: typeof import("../src/lib/roadbookAlerts.js");
let id: string;
let sent: string[] = [];
let suivi: Record<string, unknown>;
let asked: { code: string; depuis: number }[] = [];

function cleanup() {
  for (const s of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + s)) rmSync(dbPath + s);
}

// 200 km plein nord, un point tous les 2 km.
const route = Array.from({ length: 101 }, (_, i) => [48 + (i * 2) / 111.195, 2, 100, i * 2]);
const at = (km: number) => [48 + km / 111.195, 2.0003] as const;
const nowS = () => Math.floor(Date.now() / 1000);
// Positions toutes les 5 min à 24 km/h, de km a à km b, la dernière il y a `ago` secondes.
const ride = (a: number, b: number, ago = 60) => {
  const out: [number, number, number, null][] = [];
  for (let km = a; km <= b + 1e-9; km += 2) out.push([Math.round(nowS() - ago - ((b - km) / 24) * 3600), ...at(km), null]);
  return out;
};

beforeAll(async () => {
  cleanup();
  process.env.DATABASE_URL = `file:${dbPath}`;
  process.env.MFA_ENCRYPTION_KEY = "66".repeat(32);
  process.env.COOKIE_SECURE = "false";
  process.env.TELEGRAM_BOT_TOKEN = "123:test";
  process.env.TELEGRAM_TRACKING_CHAT_ID = CHANNEL;
  execSync("npx prisma migrate deploy", { cwd: repoRoot, stdio: "pipe" });
  ({ prisma } = await import("../src/db.js"));
  lib = await import("../src/lib/trackerCheckins.js");
  alerts = await import("../src/lib/roadbookAlerts.js");
  const user = await prisma.user.create({ data: { email: "t@example.com", prenom: "David", passwordHash: "x" } });
  const r = await prisma.roadbook.create({
    data: {
      userId: user.id, title: "BRM <200>", classKm: 200, limitMinutes: 810, distanceKm: 200, fileName: "a.gpx", filePath: "x", pois: "[]", liveTrackUrl: LINK,
      startAt: new Date(), points: JSON.stringify(route),
      controls: JSON.stringify([{ name: "Départ", km: 0, stopMinutes: 0 }, { name: "CP1", km: 15, stopMinutes: 5 }, { name: "CP2", km: 31, stopMinutes: 5 }, { name: "Arrivée", km: 200, stopMinutes: 0 }]),
    },
  });
  id = r.id;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma?.$disconnect();
  cleanup();
});

beforeEach(async () => {
  sent = [];
  asked = [];
  suivi = { acces: true, messages: [], etapes: [], points: [] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("t1000e_suivi")) {
        const q = JSON.parse(String(init?.body));
        asked.push(q);
        const points = (suivi.points as [number][]).filter((p) => p[0] > q.depuis);
        return Response.json({ ...suivi, points });
      }
      if (String(url).includes("api.telegram.org")) {
        sent.push(JSON.parse(String(init?.body)).text);
        return Response.json({ ok: true, result: {} });
      }
      return new Response("non", { status: 404 });
    }),
  );
  await prisma.roadbookCheckin.deleteMany({});
  await prisma.roadbookAlert.deleteMany({});
  await prisma.roadbook.update({ where: { id }, data: { lastAnnouncedAt: null, telegramAnnounce: true, startAt: new Date(Date.now() - 3600_000) } });
});

const checkins = () => prisma.roadbookCheckin.findMany({ where: { roadbookId: id }, orderBy: { at: "asc" } });
const again = () => prisma.roadbook.update({ where: { id }, data: { lastAnnouncedAt: null } });

describe("pointage automatique par le tracker", () => {
  it("annonce le départ, puis chaque contrôle une seule fois, à l'heure du passage", async () => {
    suivi.points = ride(0, 4);
    expect(await lib.checkTrackers()).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("C'est parti");
    expect(sent[0]).toContain("BRM &lt;200&gt;");
    expect(asked[0].code).toBe("AbCdEf0123456789_-AbCd");

    await prisma.roadbookCheckin.updateMany({ data: { at: new Date(Date.now() - 50 * 60_000) } });
    await again();
    suivi.points = ride(2, 20);
    sent = [];
    expect(await lib.checkTrackers()).toBe(1);
    const cp = (await checkins()).find((c) => c.source === "controle")!;
    expect(cp.km).toBe(15);
    // Il roule à 24 km/h : 5 km après le contrôle, le passage date de 12 min 30 (et 1 min de réception).
    expect(Math.abs(cp.at.getTime() / 1000 - (nowS() - 60 - 750))).toBeLessThan(90);
    await again();
    sent = [];
    expect(await lib.checkTrackers()).toBe(0);
    expect(sent).toEqual([]);
  });

  it("après une coupure, enregistre tous les contrôles mais ne publie que le dernier", async () => {
    await prisma.roadbook.update({ where: { id }, data: { startAt: new Date(Date.now() - 2 * 3600_000) } });
    suivi.points = ride(0, 40).filter((_, i, l) => i === 0 || i > l.length - 4);
    await lib.checkTrackers();
    expect((await checkins()).map((c) => [c.source, c.km])).toEqual([["gps", 0], ["controle", 15], ["controle", 31]]);
    expect(sent.filter((t) => t.includes("PROGRESSION"))).toHaveLength(1);
  });

  it("pointe en silence entre deux contrôles et n'annonce rien avant l'heure ou hors du tracé", async () => {
    await prisma.roadbookCheckin.create({ data: { roadbookId: id, km: 32, source: "gps", at: new Date(Date.now() - 40 * 60_000) } });
    suivi.points = ride(34, 46);
    expect(await lib.checkTrackers()).toBe(0);
    expect((await checkins()).at(-1)?.km).toBeCloseTo(46, 0);
    expect(sent).toEqual([]);

    await prisma.roadbookCheckin.deleteMany({});
    suivi.points = ride(0, 6).map(([t, la]) => [t, la, 3, null]);
    await lib.checkTrackers();
    expect(await checkins()).toEqual([]);

    await prisma.roadbook.update({ where: { id }, data: { startAt: new Date(Date.now() + 3600_000) } });
    asked = [];
    await lib.checkTrackers();
    expect(asked).toEqual([]);
  });

  it("annonce les kilomètres ronds loin des contrôles, une seule fois, après un contrôle s'il y en a un", async () => {
    await prisma.roadbook.update({ where: { id }, data: { startAt: new Date(Date.now() - 5 * 3600_000) } });
    await prisma.roadbookCheckin.create({ data: { roadbookId: id, km: 90, source: "gps", at: new Date(Date.now() - 50 * 60_000) } });
    suivi.points = ride(92, 104);
    expect(await lib.checkTrackers()).toBe(1);
    expect(sent[0]).toContain("100 km parcourus");
    await again();
    sent = [];
    await lib.checkTrackers();
    expect(sent).toEqual([]);

    // Coupure du km 20 au km 60 : CP2 (km 31) et le km 50 sont enregistrés, seul CP2 est publié.
    await prisma.roadbookCheckin.deleteMany({});
    await prisma.roadbookCheckin.create({ data: { roadbookId: id, km: 20, source: "gps", at: new Date(Date.now() - 110 * 60_000) } });
    suivi.points = ride(58, 62);
    await again();
    sent = [];
    await lib.checkTrackers();
    expect((await checkins()).map((c) => c.km)).toEqual([20, 31, 50]);
    expect(sent.join()).not.toContain("50 km parcourus");
  });

  it("dit le repos à l'étape et retient l'alerte de silence", async () => {
    await prisma.roadbook.update({ where: { id }, data: { startAt: new Date(Date.now() - 7 * 3600_000) } });
    await prisma.roadbookCheckin.create({ data: { roadbookId: id, km: 99, source: "gps", at: new Date(Date.now() - 4.2 * 3600_000) } });
    suivi.points = ride(100, 100, 4 * 3600);
    suivi.etapes = [["Nuit 1", nowS() - 4 * 3600, null, nowS() + 3600]];
    expect(await lib.checkTrackers()).toBe(1);
    expect(sent[0]).toContain("À l'étape prévue depuis");
    expect((await checkins()).at(-1)?.status).toBe("pause");
    sent = [];
    await alerts.checkRoadbookAlerts();
    expect(sent.some((t) => t.includes("Pas de nouveau pointage"))).toBe(false);
    await again();
    expect(await lib.checkTrackers()).toBe(0);
  });

  it("pointe l'arrivée puis s'arrête", async () => {
    await prisma.roadbook.update({ where: { id }, data: { startAt: new Date(Date.now() - 9 * 3600_000) } });
    await prisma.roadbookCheckin.create({ data: { roadbookId: id, km: 188, source: "gps", at: new Date(Date.now() - 35 * 60_000) } });
    suivi.points = ride(190, 200);
    expect(await lib.checkTrackers()).toBe(1);
    expect(sent[0]).toContain("ARRIVÉ");
    asked = [];
    await lib.checkTrackers();
    expect(asked).toEqual([]);
  });

  it("recopie les messages du cycliste une seule fois, échappés, et respecte la publication coupée", async () => {
    suivi.messages = [[nowS() - 30, "J'ai besoin d'aide, appelez-moi <b>"], [nowS() - 100, "Crevaison"], [nowS() - 90_000, "Hier"]];
    expect(await lib.checkTrackers()).toBe(2);
    expect(sent[0]).toContain("💬");
    expect(sent[1]).toContain("🆘");
    expect(sent[1]).toContain("&lt;b&gt;");
    expect(await lib.checkTrackers()).toBe(0);
    await prisma.roadbookAlert.deleteMany({});
    await prisma.roadbook.update({ where: { id }, data: { telegramAnnounce: false } });
    expect(await lib.checkTrackers()).toBe(0);
  });

  it("ne fait rien avec un lien coupé", async () => {
    suivi = { acces: false };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ acces: false })));
    expect(await lib.checkTrackers()).toBe(0);
    expect(await checkins()).toEqual([]);
  });
});

describe("kilomètres annoncés", () => {
  it("adapte le rythme à la distance et évite les contrôles", () => {
    expect(lib.milestones(203.8, [])).toEqual([50, 100, 150]);
    expect(lib.milestones(203.8, [60, 148])).toEqual([100]);
    expect(lib.milestones(300.1, [190])).toEqual([100]);
    expect(lib.milestones(401.8, [])).toEqual([100, 200, 300]);
    expect(lib.milestones(1000, [37.4, 109.1, 207.3, 230.2, 283.2, 349, 414.8, 955])).toEqual([300, 500, 600, 700, 800, 900]);
    expect(lib.milestones(81, [])).toEqual([41]);
    expect(lib.milestones(40, [])).toEqual([]);
  });
});

describe("suivi le long du tracé", () => {
  it("distingue l'aller du retour sur la même route", () => {
    const pts = [...Array.from({ length: 21 }, (_, i) => ({ lat: 48 + i / 111.195, lon: 2, ele: null, distKm: i })), ...Array.from({ length: 20 }, (_, i) => ({ lat: 48 + (19 - i) / 111.195, lon: 2, ele: null, distKm: 21 + i }))];
    const pos = Array.from({ length: 39 }, (_, i): [number, number, number, null] => [i * 150, 48 + (i <= 20 ? i : 40 - i) / 111.195, 2, null]);
    const p = lib.followRoute(pts, pos, null, 0);
    expect(p[10].km).toBeCloseTo(10, 0);
    expect(p[35].km).toBeCloseTo(35, 0);
  });
});
