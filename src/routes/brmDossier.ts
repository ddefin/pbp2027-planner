import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { getSessionUser } from "../lib/session.js";
import { deleteUploadedFile, readUploadedFile, saveUploadedFile } from "../lib/fileStorage.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { GeocodeError, searchPlaces } from "../lib/geocode.js";
import { fetchFranceBrmCatalog } from "../lib/acpCatalog.js";
import { CATALOG_FROM, CATALOG_TO, CALENDAR_DISTANCES } from "../lib/brm.js";
import { extractPdfText, ocrBuffer, OcrUnavailableError, parseBooking, PdfTextError } from "../lib/bookingExtract.js";
import { contentDisposition } from "../lib/contentDisposition.js";

// « Mon dossier » d'un BRM : coffre privé (inscription, hébergement, pièces jointes).
// Toutes les routes exigent la session ET que le BRM appartienne à la personne connectée :
// un identifiant d'un autre compte répond 404, comme s'il n'existait pas.

export const DOSSIER_STATUTS = ["a-faire", "en-cours", "inscrit", "confirme"] as const;
export const FILE_KINDS = ["inscription", "hebergement", "autre"] as const;

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 Mo : un PDF de réservation ou une photo de téléphone
const MAX_FILES_PER_DOSSIER = 30;
// Un 1000 km demande rarement plus de 3 ou 4 nuits ; 6 laisse de la marge (repérage, veille…).
export const MAX_HEBERGEMENTS = 6;

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

// Le type annoncé par le navigateur ne suffit pas : on vérifie aussi les premiers octets,
// pour qu'un fichier quelconque renommé en .pdf ne soit jamais servi comme tel.
export function matchesSignature(mime: string, b: Buffer): boolean {
  const startsWith = (sig: number[], offset = 0) => sig.every((v, i) => b[offset + i] === v);
  switch (mime) {
    case "application/pdf":
      return startsWith([0x25, 0x50, 0x44, 0x46]); // %PDF
    case "image/jpeg":
      return startsWith([0xff, 0xd8, 0xff]);
    case "image/png":
      return startsWith([0x89, 0x50, 0x4e, 0x47]);
    case "image/webp":
      return startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8); // RIFF....WEBP
    case "image/heic":
    case "image/heif":
      return startsWith([0x66, 0x74, 0x79, 0x70], 4); // ....ftyp
    default:
      return false;
  }
}

// Champ texte facultatif : une chaîne vide efface la valeur (null en base).
export const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

// Lien : http(s) uniquement. Un « javascript: » collé dans le champ ne doit jamais devenir
// un lien cliquable dans l'interface.
export const optUrl = z
  .string()
  .trim()
  .max(500)
  .transform((v) => (v === "" ? null : v))
  .refine((v) => v === null || /^https?:\/\/[^\s]+$/i.test(v), { message: "invalid_url" })
  .nullable()
  .optional();

export const optDate = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .refine((v) => v === null || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))), {
    message: "invalid_date",
  })
  .nullable()
  .optional();

const dossierSchema = z.object({
  inscriptionStatut: z.enum(DOSSIER_STATUTS).optional(),
  inscriptionLien: optUrl,
  inscriptionNumero: optText(60),
  inscriptionNotes: optText(2000),
  hebergementNom: optText(120),
  hebergementAdresse: optText(300),
  hebergementLat: z.number().min(-90).max(90).nullable().optional(),
  hebergementLon: z.number().min(-180).max(180).nullable().optional(),
  hebergementArrivee: optDate,
  hebergementDepart: optDate,
  hebergementLien: optUrl,
  hebergementRef: optText(60),
  hebergementAnnulation: optText(500),
  hebergementNotes: optText(2000),
});

// Un logement (nuit) du dossier. `id` obligatoire à l'enregistrement : on ne met à jour que des
// logements existants, créés par POST …/hebergements (ce qui leur donne un identifiant tout de
// suite, pour y joindre des pièces avant même le premier enregistrement).
export const hebergementSchema = z.object({
  id: z.string().min(1).max(40),
  libelle: optText(60),
  nom: optText(120),
  adresse: optText(300),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lon: z.number().min(-180).max(180).nullable().optional(),
  arrivee: optDate,
  depart: optDate,
  lien: optUrl,
  ref: optText(60),
  annulation: optText(500),
  notes: optText(2000),
});
const dossierPutSchema = dossierSchema.extend({
  hebergements: z.array(hebergementSchema).max(MAX_HEBERGEMENTS).optional(),
});

// Anciens champs « hebergement* » (un seul logement) : toujours acceptés et renvoyés, ils
// correspondent au premier logement. Une page restée ouverte sur l'ancienne version de l'appli
// (cache hors ligne) continue donc de fonctionner.
const LEGACY_FIELDS = {
  hebergementNom: "nom",
  hebergementAdresse: "adresse",
  hebergementLat: "lat",
  hebergementLon: "lon",
  hebergementArrivee: "arrivee",
  hebergementDepart: "depart",
  hebergementLien: "lien",
  hebergementRef: "ref",
  hebergementAnnulation: "annulation",
  hebergementNotes: "notes",
} as const;

export type HebInput = Partial<Omit<z.infer<typeof hebergementSchema>, "id">>;

const toDate = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : new Date(`${v}T00:00:00.000Z`));

export function hebergementData(h: HebInput) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined) continue;
    out[k] = k === "arrivee" || k === "depart" ? toDate(v as string | null) : v;
  }
  return out;
}

// Erreur de saisie d'un logement, ou null : coordonnées par paire, départ après l'arrivée.
// `current` : dates déjà en base, pour un envoi partiel (seuls les champs modifiés).
export function hebergementError(h: HebInput, current?: { arrivee: Date | null; depart: Date | null }): string | null {
  if ((h.lat === undefined) !== (h.lon === undefined) || (h.lat === null) !== (h.lon === null)) return "invalid_coords";
  const arrivee = h.arrivee !== undefined ? h.arrivee : day(current?.arrivee ?? null);
  const depart = h.depart !== undefined ? h.depart : day(current?.depart ?? null);
  if (arrivee && depart && depart < arrivee) return "invalid_dates";
  return null;
}

type DossierRow = NonNullable<Awaited<ReturnType<typeof loadDossier>>>;

// Un dossier se range sous une « clé » : l'identifiant d'un BRM perso (cuid) ou « cat-<id> »
// pour un BRM du calendrier. Les deux familles ne peuvent pas se confondre (un cuid ne
// commence jamais par « cat- » et ne contient pas 16 caractères hexadécimaux après).
export const CATALOG_KEY = /^cat-([0-9a-f]{16})$/;

export interface Scope {
  key: string;
  lieu: () => Promise<string | null>; // chargé seulement pour la recherche d'adresse
  where: { brmEventId: string } | { userId_catalogEventId: { userId: string; catalogEventId: string } };
  create: { brmEventId: string } | { userId: string; catalogEventId: string };
  owns: (d: { brmEventId: string | null; userId: string | null; catalogEventId: string | null }) => boolean;
  catalogEventId: string | null;
}

// Équipe de la personne pour ce brevet du calendrier (au plus une), ou null.
export async function myEquipeId(userId: string, catalogEventId: string | null): Promise<string | null> {
  if (!catalogEventId) return null;
  const m = await prisma.brmEquipeMembre.findUnique({ where: { userId_catalogEventId: { userId, catalogEventId } }, select: { equipeId: true } });
  return m?.equipeId ?? null;
}

// Logement accessible : dans son propre dossier (« owner ») ou commun à son équipe (« team »).
async function hebergementAccess(userId: string, scope: Scope, h: { equipeId: string | null; dossier: { brmEventId: string | null; userId: string | null; catalogEventId: string | null } }) {
  if (scope.owns(h.dossier)) return "owner" as const;
  if (h.equipeId && h.dossier.catalogEventId === scope.catalogEventId && (await myEquipeId(userId, scope.catalogEventId)) === h.equipeId) return "team" as const;
  return null;
}

// Pièce accessible : celles de son dossier, ou celles d'un logement commun de son équipe.
async function fileAccess(
  userId: string,
  scope: Scope,
  f: { dossier: { brmEventId: string | null; userId: string | null; catalogEventId: string | null }; hebergement: { equipeId: string | null } | null },
) {
  if (scope.owns(f.dossier)) return "owner" as const;
  if (f.hebergement) return hebergementAccess(userId, scope, { equipeId: f.hebergement.equipeId, dossier: f.dossier });
  return null;
}

async function loadDossier(scope: Scope) {
  return prisma.brmDossier.findUnique({
    where: scope.where,
    include: {
      files: { orderBy: { createdAt: "desc" } },
      hebergements: { orderBy: [{ position: "asc" }, { createdAt: "asc" }] },
    },
  });
}

export async function catalogVille(catalogEventId: string): Promise<string | null> {
  try {
    const events = await fetchFranceBrmCatalog({ from: CATALOG_FROM, to: CATALOG_TO, distances: CALENDAR_DISTANCES });
    return events.find((e) => e.id === catalogEventId)?.ville ?? null;
  } catch {
    return null; // calendrier injoignable : la recherche d'adresse se fera sans la ville
  }
}

export function day(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

export function serializeHebergement(h: DossierRow["hebergements"][number]) {
  return {
    id: h.id,
    position: h.position,
    libelle: h.libelle,
    nom: h.nom,
    adresse: h.adresse,
    lat: h.lat,
    lon: h.lon,
    arrivee: day(h.arrivee),
    depart: day(h.depart),
    lien: h.lien,
    ref: h.ref,
    annulation: h.annulation,
    notes: h.notes,
    partage: Boolean(h.equipeId),
  };
}

export function serializeFile(f: { id: string; kind: string; fileName: string; fileMimeType: string; hebergementId: string | null; createdAt: Date }) {
  return {
    id: f.id,
    kind: f.kind,
    fileName: f.fileName,
    fileMimeType: f.fileMimeType,
    hebergementId: f.hebergementId,
    createdAt: f.createdAt.toISOString(),
  };
}

function serialize(d: DossierRow) {
  const first = d.hebergements[0];
  return {
    id: d.id,
    brmEventId: d.brmEventId ?? (d.catalogEventId ? `cat-${d.catalogEventId}` : ""),
    inscriptionStatut: d.inscriptionStatut,
    inscriptionLien: d.inscriptionLien,
    inscriptionNumero: d.inscriptionNumero,
    inscriptionNotes: d.inscriptionNotes,
    hebergements: d.hebergements.map(serializeHebergement),
    // Compatibilité : premier logement sous les anciens noms.
    hebergementNom: first?.nom ?? null,
    hebergementAdresse: first?.adresse ?? null,
    hebergementLat: first?.lat ?? null,
    hebergementLon: first?.lon ?? null,
    hebergementArrivee: day(first?.arrivee ?? null),
    hebergementDepart: day(first?.depart ?? null),
    hebergementLien: first?.lien ?? null,
    hebergementRef: first?.ref ?? null,
    hebergementAnnulation: first?.annulation ?? null,
    hebergementNotes: first?.notes ?? null,
    files: d.files.map(serializeFile),
    updatedAt: d.updatedAt.toISOString(),
  };
}

// Premier logement du dossier, créé s'il n'existe pas encore (anciens champs, pièce d'hébergement
// envoyée sans logement précis).
async function firstHebergementId(dossierId: string): Promise<string> {
  const h = await prisma.brmHebergement.findFirst({ where: { dossierId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true } });
  if (h) return h.id;
  return (await prisma.brmHebergement.create({ data: { dossierId, position: 0 }, select: { id: true } })).id;
}

// Retrouve le BRM visé ET vérifie qu'il est à la personne connectée (sinon null → 404).
// BRM du calendrier : la personne doit l'avoir choisi (participation) ou y avoir déjà un
// dossier (qui reste accessible même si elle retire ensuite son choix).
export async function resolveScope(userId: string, key: string): Promise<Scope | null> {
  const cat = CATALOG_KEY.exec(key);
  if (cat) {
    const catalogEventId = cat[1];
    const [participation, existing, membre] = await Promise.all([
      prisma.brmParticipation.findUnique({ where: { userId_catalogEventId: { userId, catalogEventId } }, select: { id: true } }),
      prisma.brmDossier.findUnique({ where: { userId_catalogEventId: { userId, catalogEventId } }, select: { id: true } }),
      prisma.brmEquipeMembre.findUnique({ where: { userId_catalogEventId: { userId, catalogEventId } }, select: { id: true } }),
    ]);
    // Invité dans une équipe : accès à son propre dossier même sans avoir encore choisi le brevet.
    if (!participation && !existing && !membre) return null;
    return {
      key,
      lieu: () => catalogVille(catalogEventId),
      where: { userId_catalogEventId: { userId, catalogEventId } },
      create: { userId, catalogEventId },
      owns: (d) => d.userId === userId && d.catalogEventId === catalogEventId,
      catalogEventId,
    };
  }
  const e = await prisma.brmEvent.findUnique({ where: { id: key }, select: { id: true, userId: true, lieu: true } });
  if (!e || e.userId !== userId) return null;
  return {
    key,
    lieu: async () => e.lieu,
    where: { brmEventId: key },
    create: { brmEventId: key },
    owns: (d) => d.brmEventId === key,
    catalogEventId: null,
  };
}

// Nom de fichier sûr pour l'en-tête HTTP : sans guillemet, retour à la ligne ni séparateur de chemin.
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[\r\n"\\/]/g, "_").replace(/[^\x20-\x7e\u00a0-\uffff]/g, "_").trim();
  return cleaned.slice(0, 120) || "document";
}

export async function brmDossierRoutes(app: FastifyInstance) {
  // Résumé de tous les BRM de la personne (pastilles de la liste) : jamais le contenu.
  app.get("/brm/dossiers/summary", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const dossiers = await prisma.brmDossier.findMany({
      where: { OR: [{ brmEvent: { userId: user.id } }, { userId: user.id }] },
      select: {
        brmEventId: true,
        catalogEventId: true,
        inscriptionStatut: true,
        _count: { select: { files: true, hebergements: true } },
      },
    });
    return reply.send({
      dossiers: dossiers.map((d) => ({
        brmEventId: d.brmEventId ?? (d.catalogEventId ? `cat-${d.catalogEventId}` : ""),
        inscriptionStatut: d.inscriptionStatut,
        hasHebergement: d._count.hebergements > 0,
        hebergementCount: d._count.hebergements,
        fileCount: d._count.files,
      })),
    });
  });

  app.get("/brm/:brmEventId/dossier", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId } = request.params as { brmEventId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    reply.header("cache-control", "private, no-store");
    const dossier = await loadDossier(scope);
    return reply.send({ dossier: dossier ? serialize(dossier) : null });
  });

  app.put("/brm/:brmEventId/dossier", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId } = request.params as { brmEventId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    const parsed = dossierPutSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_input", details: parsed.error.flatten() });

    const p = parsed.data;
    const data = {
      ...(p.inscriptionStatut !== undefined ? { inscriptionStatut: p.inscriptionStatut } : {}),
      ...(p.inscriptionLien !== undefined ? { inscriptionLien: p.inscriptionLien } : {}),
      ...(p.inscriptionNumero !== undefined ? { inscriptionNumero: p.inscriptionNumero } : {}),
      ...(p.inscriptionNotes !== undefined ? { inscriptionNotes: p.inscriptionNotes } : {}),
    };

    // Anciens champs → premier logement.
    const legacy: HebInput = {};
    for (const [from, to] of Object.entries(LEGACY_FIELDS)) {
      const v = p[from as keyof typeof LEGACY_FIELDS];
      if (v !== undefined) (legacy as Record<string, unknown>)[to] = v;
    }
    const hasLegacy = Object.keys(legacy).length > 0;
    if (hasLegacy && p.hebergements) return reply.code(400).send({ error: "invalid_input" });

    if (hebergementError(legacy)) return reply.code(400).send({ error: hebergementError(legacy) });

    const dossier = await prisma.brmDossier.upsert({
      where: scope.where,
      create: { ...scope.create, ...data },
      update: data,
      select: { id: true },
    });

    if (p.hebergements) {
      const existing = await prisma.brmHebergement.findMany({ where: { dossierId: dossier.id }, select: { id: true, arrivee: true, depart: true } });
      const known = new Map(existing.map((h) => [h.id, h]));
      if (p.hebergements.some((h) => !known.has(h.id))) return reply.code(400).send({ error: "unknown_hebergement" });
      // L'interface n'envoie que les champs modifiés : on vérifie les dates avec celles déjà en base.
      for (const { id: hid, ...h } of p.hebergements) {
        const err = hebergementError(h, known.get(hid) as { arrivee: Date | null; depart: Date | null } | undefined);
        if (err) return reply.code(400).send({ error: err });
      }
      // L'ordre de la liste devient l'ordre d'affichage (nuit 1, nuit 2…).
      await prisma.$transaction(
        p.hebergements.map(({ id, ...h }, position) =>
          prisma.brmHebergement.update({ where: { id }, data: { ...hebergementData(h), position } }),
        ),
      );
    } else if (hasLegacy) {
      const id = await firstHebergementId(dossier.id);
      await prisma.brmHebergement.update({ where: { id }, data: hebergementData(legacy) });
    }

    const full = await loadDossier(scope);
    reply.header("cache-control", "private, no-store");
    return reply.send({ dossier: full ? serialize(full) : null });
  });

  // Ajoute un logement vide (« Nuit 2 »…) et renvoie le dossier.
  app.post("/brm/:brmEventId/dossier/hebergements", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId } = request.params as { brmEventId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    const body = z.object({ libelle: optText(60) }).safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "invalid_input" });

    const dossier = await prisma.brmDossier.upsert({ where: scope.where, create: scope.create, update: {}, select: { id: true } });
    const all = await prisma.brmHebergement.findMany({ where: { dossierId: dossier.id }, select: { position: true } });
    if (all.length >= MAX_HEBERGEMENTS) return reply.code(409).send({ error: "too_many_hebergements" });
    const position = all.reduce((m, h) => Math.max(m, h.position + 1), 0);
    const created = await prisma.brmHebergement.create({
      data: { dossierId: dossier.id, position, libelle: body.data.libelle ?? null },
      select: { id: true },
    });

    const full = await loadDossier(scope);
    reply.header("cache-control", "private, no-store");
    return reply.code(201).send({ hebergementId: created.id, dossier: full ? serialize(full) : null });
  });

  // Rend un de SES logements commun à son équipe (ou de nouveau privé).
  app.put("/brm/:brmEventId/dossier/hebergements/:hebergementId/partage", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId, hebergementId } = request.params as { brmEventId: string; hebergementId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });
    const body = z.object({ partage: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_input" });

    const h = await prisma.brmHebergement.findUnique({ where: { id: hebergementId }, include: { dossier: true } });
    if (!h || !scope.owns(h.dossier)) return reply.code(404).send({ error: "not_found" });
    const equipeId = await myEquipeId(user.id, scope.catalogEventId);
    if (body.data.partage && !equipeId) return reply.code(409).send({ error: "no_equipe" });

    await prisma.brmHebergement.update({ where: { id: hebergementId }, data: { equipeId: body.data.partage ? equipeId : null } });
    const full = await loadDossier(scope);
    reply.header("cache-control", "private, no-store");
    return reply.send({ dossier: full ? serialize(full) : null });
  });

  // Retire un logement. Ses pièces ne sont PAS supprimées : elles passent dans « Autres pièces ».
  app.delete("/brm/:brmEventId/dossier/hebergements/:hebergementId", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId, hebergementId } = request.params as { brmEventId: string; hebergementId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    const h = await prisma.brmHebergement.findUnique({ where: { id: hebergementId }, include: { dossier: true } });
    if (!h || !scope.owns(h.dossier)) return reply.code(404).send({ error: "not_found" });

    await prisma.$transaction([
      prisma.brmDossierFile.updateMany({ where: { hebergementId }, data: { kind: "autre", hebergementId: null } }),
      prisma.brmHebergement.delete({ where: { id: hebergementId } }),
    ]);

    const full = await loadDossier(scope);
    reply.header("cache-control", "private, no-store");
    return reply.send({ dossier: full ? serialize(full) : null });
  });

  // Recherche d'adresse d'un hébergement à partir de son nom (OpenStreetMap). Ne part que sur
  // clic, jamais à la frappe. N'envoie à OpenStreetMap que le texte cherché et la ville du BRM.
  app.get("/brm/:brmEventId/dossier/hebergement/recherche", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId } = request.params as { brmEventId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    const q = String((request.query as { q?: string }).q ?? "").trim();
    if (q.length < 3 || q.length > 120) return reply.code(400).send({ error: "invalid_query" });

    const limited = checkRateLimit(`geocode:${user.id}`, 20, 10 * 60 * 1000);
    if (!limited.allowed) {
      reply.header("retry-after", String(Math.ceil(limited.retryAfterMs / 1000)));
      return reply.code(429).send({ error: "rate_limited" });
    }

    try {
      const resultats = await searchPlaces(q, await scope.lieu());
      reply.header("cache-control", "private, no-store");
      return reply.send({ resultats });
    } catch (e) {
      if (e instanceof GeocodeError) return reply.code(502).send({ error: "geocode_unavailable" });
      throw e;
    }
  });

  // Ajout d'une pièce. Le type de pièce passe dans l'adresse (?kind=hebergement) : avec
  // @fastify/multipart, un champ placé après le fichier n'est pas encore lu quand on traite le fichier.
  app.post("/brm/:brmEventId/dossier/files", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId } = request.params as { brmEventId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    const query = request.query as { kind?: string; hebergementId?: string };
    const kindRaw = query.kind ?? "autre";
    if (!(FILE_KINDS as readonly string[]).includes(kindRaw)) return reply.code(400).send({ error: "invalid_kind" });
    if (query.hebergementId !== undefined && kindRaw !== "hebergement") return reply.code(400).send({ error: "invalid_kind" });

    const file = await request.file({ limits: { fileSize: MAX_FILE_BYTES } });
    if (!file) return reply.code(400).send({ error: "no_file" });
    const mimeType = file.mimetype || "application/octet-stream";
    if (!ALLOWED_MIME_TYPES.has(mimeType)) return reply.code(400).send({ error: "invalid_file_type" });

    const buffer = await file.toBuffer();
    if (file.file.truncated || buffer.length > MAX_FILE_BYTES) return reply.code(413).send({ error: "file_too_large" });
    if (!matchesSignature(mimeType, buffer)) return reply.code(400).send({ error: "invalid_file_type" });

    // Pièce d'hébergement : rattachée au logement indiqué — le sien, ou un logement commun de
    // son équipe (la pièce rejoint alors le dossier de celui qui a créé le logement) —, sinon au premier.
    let dossierId: string;
    let hebergementId: string | null = null;
    const target = query.hebergementId
      ? await prisma.brmHebergement.findUnique({ where: { id: query.hebergementId }, include: { dossier: true } })
      : null;
    if (query.hebergementId) {
      if (!target || !(await hebergementAccess(user.id, scope, target))) return reply.code(404).send({ error: "not_found" });
      dossierId = target.dossierId;
      hebergementId = target.id;
    } else {
      dossierId = (await prisma.brmDossier.upsert({ where: scope.where, create: scope.create, update: {}, select: { id: true } })).id;
      if (kindRaw === "hebergement") hebergementId = await firstHebergementId(dossierId);
    }
    const dossier = { id: dossierId };
    const count = await prisma.brmDossierFile.count({ where: { dossierId: dossier.id } });
    if (count >= MAX_FILES_PER_DOSSIER) return reply.code(409).send({ error: "too_many_files" });

    const filePath = await saveUploadedFile("dossiers", buffer);
    const created = await prisma.brmDossierFile.create({
      data: { dossierId: dossier.id, kind: kindRaw, hebergementId, uploadedById: user.id, fileName: safeFileName(file.filename), fileMimeType: mimeType, filePath },
    });
    return reply.code(201).send({ file: serializeFile(created) });
  });

  app.get("/brm/:brmEventId/dossier/files/:fileId", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId, fileId } = request.params as { brmEventId: string; fileId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    const f = await prisma.brmDossierFile.findUnique({ where: { id: fileId }, include: { dossier: true, hebergement: { select: { equipeId: true } } } });
    const access = f ? await fileAccess(user.id, scope, f) : null;
    if (!f || !access) return reply.code(404).send({ error: "not_found" });

    const content = await readUploadedFile(f.filePath).catch(() => null);
    if (!content) return reply.code(404).send({ error: "not_found" });
    reply.header("content-type", f.fileMimeType);
    reply.header("content-disposition", contentDisposition("inline", f.fileName));
    reply.header("x-content-type-options", "nosniff");
    reply.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    reply.header("cache-control", "private, no-store");
    return reply.send(content);
  });

  // Lit une confirmation PDF déjà déposée et PROPOSE des valeurs (rien n'est enregistré : l'utilisateur
  // relit puis enregistre lui-même). Traitement local, le PDF ne quitte pas le serveur.
  app.post("/brm/:brmEventId/dossier/files/:fileId/analyse", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId, fileId } = request.params as { brmEventId: string; fileId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    const f = await prisma.brmDossierFile.findUnique({ where: { id: fileId }, include: { dossier: true, hebergement: { select: { equipeId: true } } } });
    const access = f ? await fileAccess(user.id, scope, f) : null;
    if (!f || !access) return reply.code(404).send({ error: "not_found" });
    const imageExt: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
    const isPdf = f.fileMimeType === "application/pdf";
    if (!isPdf && !imageExt[f.fileMimeType]) return reply.code(400).send({ error: "unsupported_type" }); // HEIC non lu

    const limited = checkRateLimit(`dossier-analyse:${user.id}`, 20, 10 * 60 * 1000);
    if (!limited.allowed) {
      reply.header("retry-after", String(Math.ceil(limited.retryAfterMs / 1000)));
      return reply.code(429).send({ error: "rate_limited" });
    }

    const content = await readUploadedFile(f.filePath).catch(() => null);
    if (!content) return reply.code(404).send({ error: "not_found" });

    try {
      let text = isPdf ? await extractPdfText(content) : "";
      let ocr = false;
      // PDF sans texte (scan) ou capture d'écran : on passe par la reconnaissance de caractères.
      if (text.trim().length < 40) {
        text = await ocrBuffer(content, isPdf ? "pdf" : "image", imageExt[f.fileMimeType]);
        ocr = true;
      }
      reply.header("cache-control", "private, no-store");
      return reply.send({ suggestions: parseBooking(text), textFound: text.trim().length > 0, ocr });
    } catch (e) {
      if (e instanceof OcrUnavailableError) return reply.code(501).send({ error: "ocr_unavailable" });
      if (e instanceof PdfTextError) return reply.code(422).send({ error: "pdf_unreadable" });
      throw e;
    }
  });

  app.delete("/brm/:brmEventId/dossier/files/:fileId", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId, fileId } = request.params as { brmEventId: string; fileId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    const f = await prisma.brmDossierFile.findUnique({ where: { id: fileId }, include: { dossier: true, hebergement: { select: { equipeId: true } } } });
    const access = f ? await fileAccess(user.id, scope, f) : null;
    if (!f || !access) return reply.code(404).send({ error: "not_found" });

    // Pièce d'un logement commun : seul celui qui l'a déposée (ou le propriétaire du logement) la retire.
    if (access === "team" && f.uploadedById !== user.id) return reply.code(403).send({ error: "forbidden" });

    await deleteUploadedFile(f.filePath);
    await prisma.brmDossierFile.delete({ where: { id: fileId } });
    return reply.code(204).send();
  });
}
