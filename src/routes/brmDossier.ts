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

// « Mon dossier » d'un BRM : coffre privé (inscription, hébergement, pièces jointes).
// Toutes les routes exigent la session ET que le BRM appartienne à la personne connectée :
// un identifiant d'un autre compte répond 404, comme s'il n'existait pas.

export const DOSSIER_STATUTS = ["a-faire", "en-cours", "inscrit", "confirme"] as const;
export const FILE_KINDS = ["inscription", "hebergement", "autre"] as const;

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 Mo : un PDF de réservation ou une photo de téléphone
const MAX_FILES_PER_DOSSIER = 20;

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
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

// Lien : http(s) uniquement. Un « javascript: » collé dans le champ ne doit jamais devenir
// un lien cliquable dans l'interface.
const optUrl = z
  .string()
  .trim()
  .max(500)
  .transform((v) => (v === "" ? null : v))
  .refine((v) => v === null || /^https?:\/\/[^\s]+$/i.test(v), { message: "invalid_url" })
  .nullable()
  .optional();

const optDate = z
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

type DossierRow = NonNullable<Awaited<ReturnType<typeof loadDossier>>>;

// Un dossier se range sous une « clé » : l'identifiant d'un BRM perso (cuid) ou « cat-<id> »
// pour un BRM du calendrier. Les deux familles ne peuvent pas se confondre (un cuid ne
// commence jamais par « cat- » et ne contient pas 16 caractères hexadécimaux après).
const CATALOG_KEY = /^cat-([0-9a-f]{16})$/;

interface Scope {
  key: string;
  lieu: () => Promise<string | null>; // chargé seulement pour la recherche d'adresse
  where: { brmEventId: string } | { userId_catalogEventId: { userId: string; catalogEventId: string } };
  create: { brmEventId: string } | { userId: string; catalogEventId: string };
  owns: (d: { brmEventId: string | null; userId: string | null; catalogEventId: string | null }) => boolean;
}

async function loadDossier(scope: Scope) {
  return prisma.brmDossier.findUnique({
    where: scope.where,
    include: { files: { orderBy: { createdAt: "desc" } } },
  });
}

async function catalogVille(catalogEventId: string): Promise<string | null> {
  try {
    const events = await fetchFranceBrmCatalog({ from: CATALOG_FROM, to: CATALOG_TO, distances: CALENDAR_DISTANCES });
    return events.find((e) => e.id === catalogEventId)?.ville ?? null;
  } catch {
    return null; // calendrier injoignable : la recherche d'adresse se fera sans la ville
  }
}

function day(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

function serialize(d: DossierRow) {
  return {
    id: d.id,
    brmEventId: d.brmEventId ?? (d.catalogEventId ? `cat-${d.catalogEventId}` : ""),
    inscriptionStatut: d.inscriptionStatut,
    inscriptionLien: d.inscriptionLien,
    inscriptionNumero: d.inscriptionNumero,
    inscriptionNotes: d.inscriptionNotes,
    hebergementNom: d.hebergementNom,
    hebergementAdresse: d.hebergementAdresse,
    hebergementLat: d.hebergementLat,
    hebergementLon: d.hebergementLon,
    hebergementArrivee: day(d.hebergementArrivee),
    hebergementDepart: day(d.hebergementDepart),
    hebergementLien: d.hebergementLien,
    hebergementRef: d.hebergementRef,
    hebergementAnnulation: d.hebergementAnnulation,
    hebergementNotes: d.hebergementNotes,
    files: d.files.map((f) => ({
      id: f.id,
      kind: f.kind,
      fileName: f.fileName,
      fileMimeType: f.fileMimeType,
      createdAt: f.createdAt.toISOString(),
    })),
    updatedAt: d.updatedAt.toISOString(),
  };
}

// Retrouve le BRM visé ET vérifie qu'il est à la personne connectée (sinon null → 404).
// BRM du calendrier : la personne doit l'avoir choisi (participation) ou y avoir déjà un
// dossier (qui reste accessible même si elle retire ensuite son choix).
async function resolveScope(userId: string, key: string): Promise<Scope | null> {
  const cat = CATALOG_KEY.exec(key);
  if (cat) {
    const catalogEventId = cat[1];
    const [participation, existing] = await Promise.all([
      prisma.brmParticipation.findUnique({ where: { userId_catalogEventId: { userId, catalogEventId } }, select: { id: true } }),
      prisma.brmDossier.findUnique({ where: { userId_catalogEventId: { userId, catalogEventId } }, select: { id: true } }),
    ]);
    if (!participation && !existing) return null;
    return {
      key,
      lieu: () => catalogVille(catalogEventId),
      where: { userId_catalogEventId: { userId, catalogEventId } },
      create: { userId, catalogEventId },
      owns: (d) => d.userId === userId && d.catalogEventId === catalogEventId,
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
  };
}

// Nom de fichier sûr pour l'en-tête HTTP : sans guillemet, retour à la ligne ni séparateur de chemin.
function safeFileName(name: string): string {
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
        hebergementNom: true,
        hebergementArrivee: true,
        _count: { select: { files: true } },
      },
    });
    return reply.send({
      dossiers: dossiers.map((d) => ({
        brmEventId: d.brmEventId ?? (d.catalogEventId ? `cat-${d.catalogEventId}` : ""),
        inscriptionStatut: d.inscriptionStatut,
        hasHebergement: Boolean(d.hebergementNom || d.hebergementArrivee),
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

    const parsed = dossierSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_input", details: parsed.error.flatten() });

    const p = parsed.data;
    const toDate = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : new Date(`${v}T00:00:00.000Z`));
    const data = {
      ...(p.inscriptionStatut !== undefined ? { inscriptionStatut: p.inscriptionStatut } : {}),
      ...(p.inscriptionLien !== undefined ? { inscriptionLien: p.inscriptionLien } : {}),
      ...(p.inscriptionNumero !== undefined ? { inscriptionNumero: p.inscriptionNumero } : {}),
      ...(p.inscriptionNotes !== undefined ? { inscriptionNotes: p.inscriptionNotes } : {}),
      ...(p.hebergementNom !== undefined ? { hebergementNom: p.hebergementNom } : {}),
      ...(p.hebergementAdresse !== undefined ? { hebergementAdresse: p.hebergementAdresse } : {}),
      ...(p.hebergementLat !== undefined ? { hebergementLat: p.hebergementLat } : {}),
      ...(p.hebergementLon !== undefined ? { hebergementLon: p.hebergementLon } : {}),
      ...(p.hebergementArrivee !== undefined ? { hebergementArrivee: toDate(p.hebergementArrivee) } : {}),
      ...(p.hebergementDepart !== undefined ? { hebergementDepart: toDate(p.hebergementDepart) } : {}),
      ...(p.hebergementLien !== undefined ? { hebergementLien: p.hebergementLien } : {}),
      ...(p.hebergementRef !== undefined ? { hebergementRef: p.hebergementRef } : {}),
      ...(p.hebergementAnnulation !== undefined ? { hebergementAnnulation: p.hebergementAnnulation } : {}),
      ...(p.hebergementNotes !== undefined ? { hebergementNotes: p.hebergementNotes } : {}),
    };

    // Les coordonnées vont par paire : une latitude sans longitude n'a aucun sens.
    if ((p.hebergementLat === undefined) !== (p.hebergementLon === undefined) || (p.hebergementLat === null) !== (p.hebergementLon === null)) {
      return reply.code(400).send({ error: "invalid_coords" });
    }

    const arrivee = data.hebergementArrivee;
    const depart = data.hebergementDepart;
    if (arrivee && depart && depart < arrivee) return reply.code(400).send({ error: "invalid_dates" });

    await prisma.brmDossier.upsert({
      where: scope.where,
      create: { ...scope.create, ...data },
      update: data,
    });
    const dossier = await loadDossier(scope);
    reply.header("cache-control", "private, no-store");
    return reply.send({ dossier: dossier ? serialize(dossier) : null });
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

    const kindRaw = (request.query as { kind?: string }).kind ?? "autre";
    if (!(FILE_KINDS as readonly string[]).includes(kindRaw)) return reply.code(400).send({ error: "invalid_kind" });

    const file = await request.file({ limits: { fileSize: MAX_FILE_BYTES } });
    if (!file) return reply.code(400).send({ error: "no_file" });
    const mimeType = file.mimetype || "application/octet-stream";
    if (!ALLOWED_MIME_TYPES.has(mimeType)) return reply.code(400).send({ error: "invalid_file_type" });

    const buffer = await file.toBuffer();
    if (file.file.truncated || buffer.length > MAX_FILE_BYTES) return reply.code(413).send({ error: "file_too_large" });
    if (!matchesSignature(mimeType, buffer)) return reply.code(400).send({ error: "invalid_file_type" });

    const dossier = await prisma.brmDossier.upsert({
      where: scope.where,
      create: scope.create,
      update: {},
      select: { id: true },
    });
    const count = await prisma.brmDossierFile.count({ where: { dossierId: dossier.id } });
    if (count >= MAX_FILES_PER_DOSSIER) return reply.code(409).send({ error: "too_many_files" });

    const filePath = await saveUploadedFile("dossiers", buffer);
    const created = await prisma.brmDossierFile.create({
      data: { dossierId: dossier.id, kind: kindRaw, fileName: safeFileName(file.filename), fileMimeType: mimeType, filePath },
    });
    return reply.code(201).send({
      file: {
        id: created.id,
        kind: created.kind,
        fileName: created.fileName,
        fileMimeType: created.fileMimeType,
        createdAt: created.createdAt.toISOString(),
      },
    });
  });

  app.get("/brm/:brmEventId/dossier/files/:fileId", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });

    const { brmEventId, fileId } = request.params as { brmEventId: string; fileId: string };
    const scope = await resolveScope(user.id, brmEventId);
    if (!scope) return reply.code(404).send({ error: "not_found" });

    const f = await prisma.brmDossierFile.findUnique({ where: { id: fileId }, include: { dossier: true } });
    if (!f || !scope.owns(f.dossier)) return reply.code(404).send({ error: "not_found" });

    const content = await readUploadedFile(f.filePath).catch(() => null);
    if (!content) return reply.code(404).send({ error: "not_found" });
    reply.header("content-type", f.fileMimeType);
    reply.header("content-disposition", `inline; filename="${safeFileName(f.fileName)}"`);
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

    const f = await prisma.brmDossierFile.findUnique({ where: { id: fileId }, include: { dossier: true } });
    if (!f || !scope.owns(f.dossier)) return reply.code(404).send({ error: "not_found" });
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

    const f = await prisma.brmDossierFile.findUnique({ where: { id: fileId }, include: { dossier: true } });
    if (!f || !scope.owns(f.dossier)) return reply.code(404).send({ error: "not_found" });

    await deleteUploadedFile(f.filePath);
    await prisma.brmDossierFile.delete({ where: { id: fileId } });
    return reply.code(204).send();
  });
}
