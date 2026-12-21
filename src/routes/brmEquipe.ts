import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { getSessionUser } from "../lib/session.js";
import { AVATAR_SELECT, avatarOf } from "../lib/avatar.js";
import { publicName } from "../lib/publicName.js";
import { notifyUser } from "../lib/notify.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { fetchFranceBrmCatalog } from "../lib/acpCatalog.js";
import { CATALOG_FROM, CATALOG_TO, CALENDAR_DISTANCES } from "../lib/brm.js";
import {
  day,
  hebergementData,
  hebergementError,
  hebergementSchema,
  myEquipeId,
  optDate,
  optText,
  resolveScope,
  serializeFile,
  serializeHebergement,
} from "./brmDossier.js";

// Équipe d'un brevet du calendrier : les randonneurs invités partagent une case
// « Organisation » (RDV de la veille, départ, transport…) et les logements que chacun
// rend communs, avec leurs pièces. Le reste de chaque dossier reste privé.

const MAX_MEMBRES = 8;
const heure = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .refine((v) => v === null || /^([01]\d|2[0-3]):[0-5]\d$/.test(v), { message: "invalid_time" })
  .nullable()
  .optional();

const organisationSchema = z.object({
  rdvDate: optDate,
  rdvHeure: heure,
  rdvLieu: optText(200),
  departHeure: heure,
  departAdresse: optText(300),
  transport: optText(500),
  notes: optText(2000),
});

const hebergementPatchSchema = hebergementSchema.omit({ id: true });

const USER_SELECT = { id: true, prenom: true, ...AVATAR_SELECT } as const;

async function brevetLabel(catalogEventId: string): Promise<string> {
  try {
    const events = await fetchFranceBrmCatalog({ from: CATALOG_FROM, to: CATALOG_TO, distances: CALENDAR_DISTANCES });
    const e = events.find((x) => x.id === catalogEventId);
    if (e) {
      const date = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${e.date}T00:00:00Z`));
      return `le BRM ${e.distance} km de ${e.ville} (${date})`;
    }
  } catch {
    // calendrier injoignable : libellé générique
  }
  return "un brevet";
}

async function loadEquipe(equipeId: string) {
  return prisma.brmEquipe.findUnique({
    where: { id: equipeId },
    include: {
      membres: { include: { user: { select: USER_SELECT } }, orderBy: { createdAt: "asc" } },
      hebergements: {
        include: { dossier: { select: { userId: true, user: { select: { prenom: true } } } }, files: { orderBy: { createdAt: "desc" } } },
        orderBy: [{ arrivee: "asc" }, { createdAt: "asc" }],
      },
    },
  });
}

async function serializeEquipe(equipeId: string, meId: string) {
  const e = await loadEquipe(equipeId);
  if (!e) return null;
  const updatedBy = e.updatedById ? e.membres.find((m) => m.userId === e.updatedById)?.user ?? (await prisma.user.findUnique({ where: { id: e.updatedById }, select: { prenom: true } })) : null;
  return {
    id: e.id,
    membres: e.membres.map((m) => ({ id: m.userId, prenom: publicName(m.user), avatar: avatarOf(m.user), moi: m.userId === meId })),
    organisation: {
      rdvDate: day(e.rdvDate),
      rdvHeure: e.rdvHeure,
      rdvLieu: e.rdvLieu,
      departHeure: e.departHeure,
      departAdresse: e.departAdresse,
      transport: e.transport,
      notes: e.notes,
    },
    modifiePar: updatedBy ? publicName(updatedBy) : null,
    modifieLe: e.updatedAt.toISOString(),
    // Logements communs des AUTRES membres (les siens sont déjà dans son dossier).
    hebergements: e.hebergements
      .filter((h) => h.dossier.userId !== meId)
      .map((h) => ({
        ...serializeHebergement(h),
        proprietaire: h.dossier.user ? publicName(h.dossier.user) : "",
        files: h.files.map((f) => ({ ...serializeFile(f), canDelete: f.uploadedById === meId })),
      })),
  };
}

export async function brmEquipeRoutes(app: FastifyInstance) {
  // Contexte commun : session + brevet du calendrier + accès au dossier.
  type Ctx =
    | { ok: true; user: NonNullable<Awaited<ReturnType<typeof getSessionUser>>>; catalogEventId: string }
    | { ok: false; code: number; error: string };
  async function context(request: FastifyRequest): Promise<Ctx> {
    const user = await getSessionUser(request);
    if (!user) return { ok: false, code: 401, error: "unauthenticated" };
    const { brmEventId } = request.params as { brmEventId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return { ok: false, code: 404, error: "not_found" };
    if (!scope.catalogEventId) return { ok: false, code: 400, error: "not_catalog" };
    return { ok: true, user, catalogEventId: scope.catalogEventId };
  }

  app.get("/brm/:brmEventId/equipe", async (request, reply) => {
    const c = await context(request);
    if (!c.ok) return reply.code(c.code).send({ error: c.error });
    const equipeId = await myEquipeId(c.user.id, c.catalogEventId);
    reply.header("cache-control", "private, no-store");
    return reply.send({ equipe: equipeId ? await serializeEquipe(equipeId, c.user.id) : null });
  });

  // Randonneurs qu'on peut inviter : ceux qui ont choisi ce brevet d'abord.
  app.get("/brm/:brmEventId/equipe/candidats", async (request, reply) => {
    const c = await context(request);
    if (!c.ok) return reply.code(c.code).send({ error: c.error });
    const [users, participants, membres] = await Promise.all([
      prisma.user.findMany({ where: { id: { not: c.user.id }, isSystem: false, suspendedAt: null }, select: USER_SELECT, orderBy: { prenom: "asc" } }),
      prisma.brmParticipation.findMany({ where: { catalogEventId: c.catalogEventId }, select: { userId: true } }),
      prisma.brmEquipeMembre.findMany({ where: { catalogEventId: c.catalogEventId }, select: { userId: true } }),
    ]);
    const onBrevet = new Set(participants.map((p) => p.userId));
    const taken = new Set(membres.map((m) => m.userId));
    const candidats = users
      .map((u) => ({ id: u.id, prenom: publicName(u), avatar: avatarOf(u), surCeBrevet: onBrevet.has(u.id), dejaEnEquipe: taken.has(u.id) }))
      .sort((a, b) => Number(b.surCeBrevet) - Number(a.surCeBrevet) || a.prenom.localeCompare(b.prenom, "fr"));
    reply.header("cache-control", "private, no-store");
    return reply.send({ candidats });
  });

  // Inviter quelqu'un : crée l'équipe au premier invité.
  app.post("/brm/:brmEventId/equipe/membres", async (request, reply) => {
    const c = await context(request);
    if (!c.ok) return reply.code(c.code).send({ error: c.error });
    const body = z.object({ userId: z.string().min(1).max(40) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_input" });
    if (body.data.userId === c.user.id) return reply.code(400).send({ error: "invalid_input" });

    const limited = checkRateLimit(`equipe-invite:${c.user.id}`, 20, 10 * 60 * 1000);
    if (!limited.allowed) return reply.code(429).send({ error: "rate_limited" });

    const invite = await prisma.user.findUnique({ where: { id: body.data.userId }, select: { id: true, isSystem: true, suspendedAt: true } });
    if (!invite || invite.isSystem || invite.suspendedAt) return reply.code(404).send({ error: "not_found" });
    const existing = await prisma.brmEquipeMembre.findUnique({ where: { userId_catalogEventId: { userId: invite.id, catalogEventId: c.catalogEventId } } });
    if (existing) return reply.code(409).send({ error: "deja_en_equipe" });

    const current = await myEquipeId(c.user.id, c.catalogEventId);
    if (current && (await prisma.brmEquipeMembre.count({ where: { equipeId: current } })) >= MAX_MEMBRES) return reply.code(409).send({ error: "equipe_complete" });

    const equipeId: string =
      current ??
      (
        await prisma.brmEquipe.create({
          data: { catalogEventId: c.catalogEventId, membres: { create: { userId: c.user.id, catalogEventId: c.catalogEventId, addedById: c.user.id } } },
          select: { id: true },
        })
      ).id;
    await prisma.brmEquipeMembre.create({ data: { equipeId, userId: invite.id, catalogEventId: c.catalogEventId, addedById: c.user.id } });

    // Notification en arrière-plan : ne retarde jamais la réponse.
    const inviter = publicName(c.user);
    const catalogEventId = c.catalogEventId;
    void brevetLabel(catalogEventId)
      .then((label) =>
        notifyUser(invite.id, "brm_equipe", `${inviter} t'a ajouté à son équipe pour ${label} : organisation et logements partagés.`, `/brm/cat-${catalogEventId}/dossier`),
      )
      .catch(() => undefined);

    reply.header("cache-control", "private, no-store");
    return reply.code(201).send({ equipe: await serializeEquipe(equipeId, c.user.id) });
  });

  // Quitter l'équipe : ses logements communs redeviennent privés ; la dernière personne
  // qui part supprime l'équipe (et son organisation).
  app.delete("/brm/:brmEventId/equipe/membres/moi", async (request, reply) => {
    const c = await context(request);
    if (!c.ok) return reply.code(c.code).send({ error: c.error });
    const equipeId = await myEquipeId(c.user.id, c.catalogEventId);
    if (!equipeId) return reply.code(404).send({ error: "not_found" });

    await prisma.$transaction([
      prisma.brmHebergement.updateMany({ where: { equipeId, dossier: { userId: c.user.id } }, data: { equipeId: null } }),
      prisma.brmEquipeMembre.delete({ where: { userId_catalogEventId: { userId: c.user.id, catalogEventId: c.catalogEventId } } }),
    ]);
    if ((await prisma.brmEquipeMembre.count({ where: { equipeId } })) === 0) await prisma.brmEquipe.delete({ where: { id: equipeId } });
    return reply.code(204).send();
  });

  // Organisation commune : chaque membre peut la modifier (champs envoyés seulement).
  app.put("/brm/:brmEventId/equipe", async (request, reply) => {
    const c = await context(request);
    if (!c.ok) return reply.code(c.code).send({ error: c.error });
    const equipeId = await myEquipeId(c.user.id, c.catalogEventId);
    if (!equipeId) return reply.code(404).send({ error: "not_found" });
    const parsed = organisationSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_input" });

    const data: Record<string, unknown> = { updatedById: c.user.id };
    for (const [k, v] of Object.entries(parsed.data)) {
      if (v === undefined) continue;
      data[k] = k === "rdvDate" ? (v === null ? null : new Date(`${v}T00:00:00.000Z`)) : v;
    }
    await prisma.brmEquipe.update({ where: { id: equipeId }, data });
    reply.header("cache-control", "private, no-store");
    return reply.send({ equipe: await serializeEquipe(equipeId, c.user.id) });
  });

  // Modifier un logement commun d'un coéquipier (champs envoyés seulement).
  app.put("/brm/:brmEventId/equipe/hebergements/:hebergementId", async (request, reply) => {
    const c = await context(request);
    if (!c.ok) return reply.code(c.code).send({ error: c.error });
    const { hebergementId } = request.params as { hebergementId: string };
    const equipeId = await myEquipeId(c.user.id, c.catalogEventId);
    const h = await prisma.brmHebergement.findUnique({ where: { id: hebergementId }, select: { equipeId: true, arrivee: true, depart: true } });
    if (!equipeId || !h || h.equipeId !== equipeId) return reply.code(404).send({ error: "not_found" });

    const parsed = hebergementPatchSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_input" });
    const err = hebergementError(parsed.data, h);
    if (err) return reply.code(400).send({ error: err });

    await prisma.brmHebergement.update({ where: { id: hebergementId }, data: hebergementData(parsed.data) });
    reply.header("cache-control", "private, no-store");
    return reply.send({ equipe: await serializeEquipe(equipeId, c.user.id) });
  });
}
