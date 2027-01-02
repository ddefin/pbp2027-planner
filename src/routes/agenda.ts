import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db.js";
import { fetchFranceBrmCatalog } from "../lib/acpCatalog.js";
import { sameOrigin } from "../lib/adminGuard.js";
import { CALENDAR_DISTANCES, CATALOG_FROM, CATALOG_TO } from "../lib/brm.js";
import { buildIcs } from "../lib/ics.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { getSessionUser } from "../lib/session.js";
import type { AgendaBrevet } from "../shared/agenda.js";

// « Fait » et « Homologué » restent dans l'agenda : un brevet ne disparaît pas une fois roulé.
const KEPT = ["inscrit", "fait", "homologue"];
const DOSSIER_KEPT = ["inscrit", "confirme"];
const catalog = () => fetchFranceBrmCatalog({ from: CATALOG_FROM, to: CATALOG_TO, distances: CALENDAR_DISTANCES });

// Brevets d'un membre où il est inscrit, d'après son statut ou son dossier.
async function registeredBrevets(userId: string): Promise<AgendaBrevet[]> {
  const [own, joined, dossiers] = await Promise.all([
    prisma.brmEvent.findMany({ where: { userId }, include: { dossier: { select: { inscriptionStatut: true } } } }),
    prisma.brmParticipation.findMany({ where: { userId }, select: { catalogEventId: true, status: true } }),
    prisma.brmDossier.findMany({ where: { userId, inscriptionStatut: { in: DOSSIER_KEPT } }, select: { catalogEventId: true } }),
  ]);
  const byDossier = new Set(dossiers.map((d: { catalogEventId: string | null }) => d.catalogEventId));
  const ids = new Set<string>();
  for (const j of joined) if (KEPT.includes(j.status) || byDossier.has(j.catalogEventId)) ids.add(j.catalogEventId);
  const list: AgendaBrevet[] = [];
  for (const e of own)
    if (KEPT.includes(e.status) || DOSSIER_KEPT.includes(e.dossier?.inscriptionStatut ?? ""))
      list.push({ id: e.id, date: e.date.toISOString().slice(0, 10), distance: e.distance, ville: e.lieu });
  if (ids.size) for (const e of await catalog()) if (ids.has(e.id)) list.push(e);
  return list.sort((a, b) => a.date.localeCompare(b.date));
}

function sendIcs(reply: FastifyReply, body: string, fileName: string) {
  return reply
    .header("content-type", "text/calendar; charset=utf-8")
    .header("content-disposition", `inline; filename="${fileName}"`)
    .header("cache-control", "private, max-age=300")
    .header("x-robots-tag", "noindex")
    .send(body);
}

export async function agendaRoutes(app: FastifyInstance) {
  async function member(request: FastifyRequest, reply: FastifyReply) {
    const user = await getSessionUser(request);
    if (!user) return void reply.code(401).send({ error: "unauthenticated" });
    if (request.method !== "GET" && !sameOrigin(request)) return void reply.code(403).send({ error: "bad_origin" });
    reply.header("cache-control", "no-store");
    return user;
  }

  app.get("/agenda", async (request, reply) => {
    const user = await member(request, reply);
    if (!user) return reply;
    const feed = await prisma.calendarFeed.findUnique({ where: { userId: user.id } });
    return { path: feed ? `/api/agenda/${feed.token}.ics` : null };
  });

  // Crée l'adresse, ou la remplace (l'ancienne cesse aussitôt de répondre).
  app.post("/agenda", async (request, reply) => {
    const user = await member(request, reply);
    if (!user) return reply;
    const token = randomBytes(24).toString("base64url");
    await prisma.calendarFeed.upsert({ where: { userId: user.id }, create: { userId: user.id, token }, update: { token, createdAt: new Date() } });
    return { path: `/api/agenda/${token}.ics` };
  });

  app.delete("/agenda", async (request, reply) => {
    const user = await member(request, reply);
    if (!user) return reply;
    await prisma.calendarFeed.deleteMany({ where: { userId: user.id } });
    return { path: null };
  });

  // Lue par les serveurs de Google ou par l'iPhone : pas de session, l'adresse fait foi.
  app.get("/agenda/:file", async (request, reply) => {
    if (!checkRateLimit(`agenda:${request.ip}`, 120, 10 * 60_000).allowed) return reply.code(429).send({ error: "rate_limited" });
    const token = /^([\w-]{32})\.ics$/.exec((request.params as { file: string }).file)?.[1];
    const feed = token ? await prisma.calendarFeed.findUnique({ where: { token }, include: { user: { select: { suspendedAt: true } } } }) : null;
    if (!feed || feed.user.suspendedAt) return reply.code(404).send({ error: "not_found" });
    let brevets: AgendaBrevet[];
    try {
      brevets = await registeredBrevets(feed.userId);
    } catch {
      // Surtout pas un agenda vide : l'iPhone ou Google effacerait les brevets.
      return reply.code(503).header("retry-after", "3600").send({ error: "catalog_unavailable" });
    }
    return sendIcs(reply, buildIcs(brevets, { name: "Mes brevets PBP 2027" }), "mes-brevets.ics");
  });

  // Un seul brevet du calendrier officiel : données publiques, sans session, pour que le
  // fichier s'ouvre aussi depuis l'appli installée sur l'écran d'accueil.
  app.get("/agenda/brm/:file", async (request, reply) => {
    if (!checkRateLimit(`agenda:${request.ip}`, 120, 10 * 60_000).allowed) return reply.code(429).send({ error: "rate_limited" });
    const id = /^([0-9a-f]{16})\.ics$/.exec((request.params as { file: string }).file)?.[1];
    if (!id) return reply.code(404).send({ error: "not_found" });
    const events = await catalog().catch(() => null);
    if (!events) return reply.code(503).send({ error: "catalog_unavailable" });
    const event = events.find((e) => e.id === id);
    if (!event) return reply.code(404).send({ error: "not_found" });
    return sendIcs(reply, buildIcs([event]), `brm-${event.distance}-${event.date}.ics`);
  });
}
