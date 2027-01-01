import type { FastifyInstance } from "fastify";
import { prisma } from "../db.js";
import { getSessionUser } from "../lib/session.js";
import { fetchFranceBrmCatalog } from "../lib/acpCatalog.js";
import { CALENDAR_DISTANCES, CATALOG_FROM, CATALOG_TO } from "../lib/brm.js";
import { readUploadedFile } from "../lib/fileStorage.js";
import { parseGpxRoute, type TrackProfilePoint } from "../lib/gpx.js";
import { fromCompactPoint, projectFirstPassage, simplifyRoute, type CompactPoint, type RoutePoint } from "../lib/geo.js";

// Brevets de la personne connectée, lus par l'admin du suivi GPS de lameteoducyclo.fr
// (admin.html, « Parcours prévu »). Lecture seule, avec la session habituelle : les deux
// adresses partagent le même domaine, le navigateur joint donc le cookie (SameSite=Strict).
// Seules ces origines peuvent lire la réponse : elle contient les adresses des logements.
export const SUIVI_ORIGINS = new Set(["https://lameteoducyclo.fr", "https://www.lameteoducyclo.fr"]);

const MAX_POINTS = 1500; // le suivi en accepte 2000
const MAX_CONTROLS = 30;
const OPEN_STATUSES = ["a-venir", "prevu", "inscrit"];

interface Brevet {
  key: string; // « cat-<id> » (calendrier), identifiant du BRM perso, ou « rb-<id> » (roadbook seul)
  distance: number;
  date: string | null; // yyyy-mm-dd, heure de Paris
  heure: string | null; // HH:MM
  nom: string;
  roadbookId: string | null;
  trace: boolean;
  hebergements: { libelle: string | null; adresse: string | null; lat: number | null; lon: number | null }[]; // sans position : le suivi cherche l'adresse
}

const parisDay = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
const parisHour = (d: Date) => d.toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });
const validHour = (v: string | null | undefined) => (v && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);

async function listBrevets(userId: string): Promise<Brevet[]> {
  const [events, participations, roadbooks, equipes] = await Promise.all([
    prisma.brmEvent.findMany({ where: { userId, status: { in: OPEN_STATUSES } }, include: { parcours: true, dossier: { include: { hebergements: true } } } }),
    prisma.brmParticipation.findMany({ where: { userId, status: { in: OPEN_STATUSES } }, select: { catalogEventId: true } }),
    prisma.roadbook.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, select: { id: true, title: true, classKm: true, startAt: true } }),
    prisma.brmEquipeMembre.findMany({ where: { userId }, include: { equipe: { include: { hebergements: true } } } }),
  ]);
  const ids = participations.map((p) => p.catalogEventId);
  const [catalog, dossiers, tracks] = ids.length
    ? await Promise.all([
        // Calendrier ACP injoignable : les BRM perso et les roadbooks restent proposés.
        fetchFranceBrmCatalog({ from: CATALOG_FROM, to: CATALOG_TO, distances: CALENDAR_DISTANCES }).catch(() => []),
        prisma.brmDossier.findMany({ where: { userId, catalogEventId: { in: ids } }, include: { hebergements: true } }),
        prisma.catalogTrack.findMany({ where: { catalogEventId: { in: ids } }, select: { catalogEventId: true } }),
      ])
    : [[], [], []];

  const today = parisDay(new Date(Date.now() - 24 * 3_600_000)); // un 600 parti hier est encore en cours
  const used = new Set<string>();
  const chosen = catalog.filter((x) => ids.includes(x.id));
  // Deux brevets de la même distance : impossible de savoir auquel revient un roadbook sans date.
  const count = (distance: number) => [...events, ...chosen].filter((x) => x.distance === distance).length;
  const roadbookFor = (distance: number, date: string) => {
    // Même jour, sinon le seul roadbook de cette distance dont la date n'est pas encore remplie.
    const same = roadbooks.filter((x) => x.classKm === distance && !used.has(x.id));
    const undated = same.filter((x) => !x.startAt);
    const r = same.find((x) => x.startAt && parisDay(x.startAt) === date) ?? (undated.length === 1 && count(distance) === 1 ? undated[0] : undefined);
    if (r) used.add(r.id);
    return r ?? null;
  };
  // Un logement commun figure dans le dossier de son auteur et dans l'équipe : une seule fois ici.
  const lodgings = (rows: { id: string; position: number; libelle: string | null; adresse: string | null; nom: string | null; lat: number | null; lon: number | null }[]) =>
    [...new Map(rows.map((h) => [h.id, h])).values()]
      .sort((a, b) => a.position - b.position)
      .filter((h) => h.adresse || (h.lat !== null && h.lon !== null))
      .map((h) => ({ libelle: h.libelle, adresse: h.adresse ?? h.nom, lat: h.lat, lon: h.lon }));

  const out: Brevet[] = [];
  for (const e of events) {
    const date = parisDay(e.date);
    const rb = roadbookFor(e.distance, date);
    out.push({
      key: e.id,
      distance: e.distance,
      date,
      heure: rb?.startAt ? parisHour(rb.startAt) : null,
      nom: e.lieu,
      roadbookId: rb?.id ?? null,
      trace: Boolean(rb || e.parcours?.filePath || e.parcours?.fileData),
      hebergements: lodgings(e.dossier?.hebergements ?? []),
    });
  }
  for (const e of chosen) {
    const rb = roadbookFor(e.distance, e.date);
    const equipe = equipes.find((m) => m.catalogEventId === e.id)?.equipe;
    out.push({
      key: `cat-${e.id}`,
      distance: e.distance,
      date: e.date,
      heure: rb?.startAt ? parisHour(rb.startAt) : validHour(equipe?.departHeure),
      nom: e.ville,
      roadbookId: rb?.id ?? null,
      trace: Boolean(rb) || tracks.some((t) => t.catalogEventId === e.id),
      hebergements: lodgings([...(dossiers.find((d) => d.catalogEventId === e.id)?.hebergements ?? []), ...(equipe?.hebergements ?? [])]),
    });
  }
  for (const r of roadbooks) {
    if (used.has(r.id)) continue;
    out.push({
      key: `rb-${r.id}`,
      distance: r.classKm,
      date: r.startAt ? parisDay(r.startAt) : null,
      heure: r.startAt ? parisHour(r.startAt) : null,
      nom: r.title,
      roadbookId: r.id,
      trace: true,
      hebergements: [],
    });
  }
  return out.filter((b) => !b.date || b.date >= today || isOngoing(b, today)).sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
}

// 600 et 1000 : jusqu'à quatre jours de route.
function isOngoing(b: Brevet, today: string): boolean {
  if (!b.date || b.distance < 600) return false;
  return new Date(`${b.date}T00:00:00Z`).getTime() + 3 * 24 * 3_600_000 >= new Date(`${today}T00:00:00Z`).getTime();
}

interface Detail {
  points: RoutePoint[];
  controles: [number, string][];
}

// Tracé et contrôles : ceux du roadbook s'il existe (les plus complets), sinon le GPX du BRM
// perso, sinon le tracé commun du calendrier et ses points de contrôle.
async function loadDetail(b: Brevet): Promise<Detail | null> {
  if (b.roadbookId) {
    const r = await prisma.roadbook.findUnique({ where: { id: b.roadbookId } });
    if (!r) return null;
    const points = (JSON.parse(r.points) as CompactPoint[]).map(fromCompactPoint);
    const controls = JSON.parse(r.controls) as { name: string; km: number }[];
    return { points, controles: controls.map((c) => [c.km, c.name]) };
  }
  if (b.key.startsWith("cat-")) {
    const catalogEventId = b.key.slice(4);
    const [track, cps] = await Promise.all([
      prisma.catalogTrack.findUnique({ where: { catalogEventId } }),
      prisma.catalogControlPoint.findMany({ where: { catalogEventId, kind: "controle" } }),
    ]);
    if (!track) return null;
    const points = (JSON.parse(track.points) as TrackProfilePoint[]).map((p) => ({ lat: p.lat, lon: p.lon, ele: p.ele, distKm: p.distKm }));
    const controles = cps.flatMap((c): [number, string][] => {
      const at = projectFirstPassage(points, c, 0, 1000);
      return at ? [[at.km, c.label]] : [];
    });
    return { points, controles };
  }
  const parcours = await prisma.parcours.findUnique({ where: { brmEventId: b.key } });
  const file = parcours?.filePath ? await readUploadedFile(parcours.filePath) : parcours?.fileData;
  const parsed = file ? parseGpxRoute(Buffer.from(file).toString("utf8")) : null;
  return parsed && { points: parsed.points, controles: [] };
}

export async function suiviRoutes(app: FastifyInstance) {
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Vary", "Origin").header("Cache-Control", "no-store");
    const origin = request.headers.origin;
    if (origin && SUIVI_ORIGINS.has(origin)) {
      reply.header("Access-Control-Allow-Origin", origin).header("Access-Control-Allow-Credentials", "true");
    }
  });

  app.get("/suivi/brevets", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    const brevets = await listBrevets(user.id);
    return reply.send({ brevets: brevets.map(({ key, distance, date, heure, nom, trace, hebergements }) => ({ key, distance, date, heure, nom, trace, hebergements: hebergements.length })) });
  });

  app.get("/suivi/brevets/:key", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    // Cherché dans les brevets de la personne : la clé d'un autre compte répond 404.
    const { key } = request.params as { key: string };
    const b = (await listBrevets(user.id)).find((x) => x.key === key);
    if (!b) return reply.code(404).send({ error: "not_found" });
    const detail = b.trace ? await loadDetail(b).catch(() => null) : null;
    if (!detail || detail.points.length < 2) return reply.code(404).send({ error: "no_track" });

    const km = detail.points[detail.points.length - 1].distKm;
    return reply.send({
      brevet: {
        key: b.key,
        distance: b.distance,
        date: b.date,
        heure: b.heure,
        nom: b.nom,
        km: Math.round(km * 100) / 100,
        points: simplifyRoute(detail.points, MAX_POINTS).map((p) => [
          Number(p.lat.toFixed(5)),
          Number(p.lon.toFixed(5)),
          Number(p.distKm.toFixed(3)),
          Number.isFinite(p.ele) ? Math.round(p.ele as number) : null,
        ]),
        // Départ et arrivée exclus : le suivi les ajoute lui-même.
        controles: detail.controles
          .filter(([k]) => k > 0.5 && k < km - 0.5)
          .sort((x, y) => x[0] - y[0])
          .slice(0, MAX_CONTROLS)
          .map(([k, name]) => [Math.round(k * 10) / 10, name.slice(0, 40)]),
        hebergements: b.hebergements,
      },
    });
  });
}
