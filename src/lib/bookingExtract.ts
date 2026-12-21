import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Pré-remplissage du dossier à partir du texte d'une confirmation de réservation (PDF).
//
// Tout se passe sur le serveur : le PDF n'est envoyé à aucun service externe. Les règles
// sont volontairement prudentes (français, anglais, espagnol) : on ne propose une valeur que
// si un libellé reconnu la précède ; sinon on laisse le champ vide. L'utilisateur relit et
// valide toujours avant d'enregistrer — rien n'est écrit dans le dossier automatiquement.

export interface BookingSuggestions {
  hebergementNom?: string;
  hebergementAdresse?: string;
  hebergementArrivee?: string; // YYYY-MM-DD
  hebergementDepart?: string; // YYYY-MM-DD
  hebergementRef?: string;
  hebergementAnnulation?: string;
}

const MAX_TEXT = 60_000;

const MONTHS: Record<string, number> = {
  janvier: 1, janv: 1, january: 1, jan: 1, enero: 1,
  février: 2, fevrier: 2, févr: 2, fevr: 2, february: 2, feb: 2, febrero: 2,
  mars: 3, march: 3, mar: 3, marzo: 3,
  avril: 4, avr: 4, april: 4, apr: 4, abril: 4,
  mai: 5, may: 5, mayo: 5,
  juin: 6, june: 6, jun: 6, junio: 6,
  juillet: 7, juil: 7, july: 7, jul: 7, julio: 7,
  août: 8, aout: 8, august: 8, aug: 8, agosto: 8,
  septembre: 9, sept: 9, september: 9, sep: 9, septiembre: 9,
  octobre: 10, oct: 10, october: 10, octubre: 10,
  novembre: 11, nov: 11, november: 11, noviembre: 11,
  décembre: 12, decembre: 12, déc: 12, dec: 12, december: 12, diciembre: 12,
};

function iso(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** Première date reconnue au début de `s` : 12/04/2027, 2027-04-12, « 12 avril 2027 », « April 12, 2027 ». */
export function parseDate(s: string): string | null {
  let m = /(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})/.exec(s);
  if (m) return iso(+m[3], +m[2], +m[1]); // jour/mois/année (usage européen)
  m = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /(\d{1,2})(?:er|st|nd|rd|th)?\s+(?:de\s+)?([A-Za-zÀ-ÿ]{3,10})\.?,?\s+(?:de\s+)?(\d{4})/.exec(s);
  if (m && MONTHS[m[2].toLowerCase()]) return iso(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  m = /([A-Za-zÀ-ÿ]{3,10})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/.exec(s);
  if (m && MONTHS[m[1].toLowerCase()]) return iso(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
  return null;
}

function clean(s: string, max: number): string {
  return s.replace(/\s+/g, " ").replace(/^[\s:–—\-•*]+|[\s:–—\-•*]+$/g, "").slice(0, max);
}

function dateAfter(text: string, labels: string): string | undefined {
  const re = new RegExp(`(?:${labels})[\\s:：.\\-–]{0,8}([^\\n]{0,70})(\\n[^\\n]{0,40})?`, "i");
  const m = re.exec(text);
  if (!m) return undefined;
  // La date est sur la ligne du libellé ; la ligne suivante n'est lue que si celle-ci n'en a pas
  // (sinon « Arrivée : 9 avril » lirait la date de départ de la ligne d'après).
  return parseDate(m[1]) ?? (m[2] && !/\d/.test(m[1]) ? parseDate(m[2]) : null) ?? undefined;
}

function lineAfter(text: string, labels: string, max: number): string | undefined {
  const re = new RegExp(`(?:^|\\n)\\s*(?:${labels})\\s*[:：]?[ \\t]*([^\\n]*)(\\n[^\\n]*)?`, "i");
  const m = re.exec(text);
  if (!m) return undefined;
  let v = clean(m[1], max);
  // Libellé seul sur sa ligne : la valeur est sur la suivante.
  if (!v && m[2]) v = clean(m[2], max);
  return v.length >= 3 ? v : undefined;
}

export function parseBooking(rawText: string): BookingSuggestions {
  const text = rawText.replace(/\r/g, "").replace(/[\u00a0\t]+/g, " ").slice(0, MAX_TEXT);
  const out: BookingSuggestions = {};

  const arrivee = dateAfter(text, "arrivée|arrivee|check-?in|arrival|date d'arrivée|llegada|entrada");
  const depart = dateAfter(text, "départ|depart|check-?out|departure|date de départ|salida");
  if (arrivee) out.hebergementArrivee = arrivee;
  if (depart && (!arrivee || depart >= arrivee)) out.hebergementDepart = depart;

  const ref = /(?:num[ée]ro de confirmation|confirmation (?:number|no\.?|code)|booking (?:number|reference|id)|reservation (?:number|code|id)|n[°o]\s*de r[ée]servation|r[ée]f[ée]rence(?: de r[ée]servation)?|c[oó]digo de reserva|localizador)\s*[:#]?\s*([A-Z0-9][A-Z0-9.\-]{4,24})/i.exec(text);
  if (ref && /\d/.test(ref[1])) out.hebergementRef = ref[1].toUpperCase();

  const nom = lineAfter(text, "h[ée]bergement|[ée]tablissement|nom de l'[ée]tablissement|h[ôo]tel|property(?: name)?|alojamiento|nombre del alojamiento", 120);
  if (nom && !/^\d/.test(nom) && !parseDate(nom)) out.hebergementNom = nom;

  let adresse = lineAfter(text, "adresse|address|direcci[óo]n", 300);
  if (adresse) {
    // Adresse coupée sur deux lignes : on ajoute la suivante si elle porte le code postal.
    const idx = text.indexOf(adresse.slice(0, 20));
    const next = idx >= 0 ? text.slice(idx + adresse.length, idx + adresse.length + 80).split("\n").map((l) => l.trim()).find(Boolean) : undefined;
    if (next && /\b\d{4,5}\b/.test(next) && !/\b\d{4,5}\b/.test(adresse)) adresse = clean(`${adresse}, ${next}`, 300);
    out.hebergementAdresse = adresse;
  }

  const annul = /([^.\n]{0,80}(?:annulation gratuite|free cancellation|annulation|cancellation|cancelaci[óo]n)[^.\n]{0,160}\.?)/i.exec(text);
  if (annul) {
    const v = clean(annul[1], 300);
    if (v.length >= 12) out.hebergementAnnulation = v;
  }
  return out;
}

export class PdfTextError extends Error {}
export class OcrUnavailableError extends Error {}

export async function extractPdfText(buffer: Buffer): Promise<string> {
  try {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text } = await extractText(pdf, { mergePages: true });
    return Array.isArray(text) ? text.join("\n") : text;
  } catch (e) {
    throw new PdfTextError(e instanceof Error ? e.message : "PDF illisible");
  }
}

// ---- OCR (PDF scannés et captures d'écran) -------------------------------------------------
// Tesseract et pdftoppm (poppler) installés dans l'image Docker ; tout reste sur le serveur.
// Un seul OCR à la fois : c'est gourmand, et sur un NAS on préfère une file d'attente à un
// serveur qui rame pour tout le monde.

const OCR_LANGS = process.env.OCR_LANGS || "fra+eng+spa";
const OCR_TIMEOUT_MS = 90_000;
const OCR_MAX_PAGES = 3;
let ocrQueue: Promise<unknown> = Promise.resolve();

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: OCR_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (!err) return resolve(stdout);
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new OcrUnavailableError(`${cmd} introuvable`));
      reject(new PdfTextError(`${cmd} a échoué`));
    });
  });
}

async function ocrImageFile(file: string): Promise<string> {
  return run("tesseract", [file, "stdout", "-l", OCR_LANGS, "--psm", "3"]);
}

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const next = ocrQueue.then(task, task);
  ocrQueue = next.catch(() => undefined);
  return next;
}

/** OCR d'une image (PNG, JPEG, WebP) ou des premières pages d'un PDF sans texte. */
export function ocrBuffer(buffer: Buffer, kind: "pdf" | "image", imageExt = "png"): Promise<string> {
  return serialized(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ocr-"));
    try {
      if (kind === "image") {
        const f = path.join(dir, `in.${imageExt}`);
        await writeFile(f, buffer);
        return await ocrImageFile(f);
      }
      const pdf = path.join(dir, "in.pdf");
      await writeFile(pdf, buffer);
      await run("pdftoppm", ["-r", "200", "-l", String(OCR_MAX_PAGES), "-png", pdf, path.join(dir, "page")]);
      const pages = (await readdir(dir)).filter((n) => n.startsWith("page") && n.endsWith(".png")).sort();
      const parts: string[] = [];
      for (const n of pages) parts.push(await ocrImageFile(path.join(dir, n)));
      return parts.join("\n");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
