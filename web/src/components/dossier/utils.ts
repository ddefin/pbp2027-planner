import { ApiError } from "../../api/auth";
import type { BookingSuggestions, DossierStatut, Hebergement, HebergementInput } from "../../api/brmDossier";

export const STATUTS: { value: DossierStatut; label: string; tone: "muted" | "warn" | "accent" | "ok" }[] = [
  { value: "a-faire", label: "À faire", tone: "muted" },
  { value: "en-cours", label: "En cours", tone: "warn" },
  { value: "inscrit", label: "Inscrit", tone: "accent" },
  { value: "confirme", label: "Confirmé", tone: "ok" },
];

// Saisie d'un logement côté page : tout en texte (champ vide = rien), sauf les coordonnées.
export interface LogementForm {
  id: string;
  libelle: string;
  nom: string;
  adresse: string;
  lat: number | null;
  lon: number | null;
  arrivee: string;
  depart: string;
  lien: string;
  ref: string;
  annulation: string;
  notes: string;
  partage: boolean;
}

export function toForm(h: Hebergement): LogementForm {
  return {
    id: h.id,
    libelle: h.libelle ?? "",
    nom: h.nom ?? "",
    adresse: h.adresse ?? "",
    lat: h.lat,
    lon: h.lon,
    arrivee: h.arrivee ?? "",
    depart: h.depart ?? "",
    lien: h.lien ?? "",
    ref: h.ref ?? "",
    annulation: h.annulation ?? "",
    notes: h.notes ?? "",
    partage: h.partage ?? false,
  };
}

const TEXT_FIELDS = ["libelle", "nom", "adresse", "arrivee", "depart", "lien", "ref", "annulation", "notes"] as const;

// Seuls les champs modifiés depuis le dernier enregistrement partent au serveur : un coéquipier
// qui a complété un logement commun entre-temps ne voit pas sa saisie écrasée.
export function diffLogement(cur: LogementForm, base?: LogementForm): Omit<HebergementInput, "id"> {
  const out: Record<string, unknown> = {};
  for (const k of TEXT_FIELDS) if (!base || cur[k] !== base[k]) out[k] = cur[k];
  if (!base || cur.lat !== base.lat || cur.lon !== base.lon) Object.assign(out, { lat: cur.lat, lon: cur.lon });
  return out;
}

export const sameLogement = (a: LogementForm, b?: LogementForm) => !!b && Object.keys(diffLogement(a, b)).length === 0;

// Complet = nom et dates renseignés (ne préjuge pas d'une réservation confirmée).
export const isComplete = (l: LogementForm) => Boolean(l.nom.trim() && l.arrivee && l.depart);

// Lien suggéré pour les étapes courantes ; le libellé reste libre.
export const ETAPES = ["Veille du départ", "Mi-parcours", "Arrivée"] as const;

export function conseilHebergement(distance: number | undefined): string {
  if (!distance) return "Ajoute un logement par nuit : la veille du départ, les arrêts en route, l'arrivée.";
  if (distance >= 1000) return "Sur un 1000 km, on prévoit souvent 3 nuits : la veille du départ et deux arrêts en route (ou l'arrivée).";
  if (distance >= 600) return "Sur un 600 km, on prévoit souvent la veille du départ et une nuit à mi-parcours.";
  if (distance >= 400) return "Sur un 400 km, on prévoit souvent la veille du départ, parfois une nuit à l'arrivée.";
  return "Utile si le départ est loin de chez toi : la nuit de la veille.";
}

const DAY = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const LONG = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const asDate = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
export const formatDay = (iso: string) => DAY.format(asDate(iso));
export const formatLong = (iso: string) => LONG.format(asDate(iso));

export function nights(arrivee: string, depart: string): number | null {
  if (!arrivee || !depart) return null;
  const n = Math.round((asDate(depart).getTime() - asDate(arrivee).getTime()) / 86_400_000);
  return n >= 0 ? n : null;
}

export function addDays(iso: string, n: number): string {
  const d = asDate(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysUntil(iso: string): number {
  const today = new Date();
  const t = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((asDate(iso).getTime() - t) / 86_400_000);
}

export const isHttpUrl = (v: string) => /^https?:\/\/\S+$/i.test(v.trim());

// Clés renvoyées par la lecture d'un document → champs d'un logement.
export const SUGGESTION_FIELDS: { key: keyof BookingSuggestions; field: keyof LogementForm; label: string }[] = [
  { key: "hebergementNom", field: "nom", label: "Nom" },
  { key: "hebergementAdresse", field: "adresse", label: "Adresse" },
  { key: "hebergementArrivee", field: "arrivee", label: "Arrivée" },
  { key: "hebergementDepart", field: "depart", label: "Départ" },
  { key: "hebergementRef", field: "ref", label: "Référence" },
  { key: "hebergementAnnulation", field: "annulation", label: "Annulation" },
];

export function uploadErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "file_too_large") return "Fichier trop gros (10 Mo maximum).";
    if (e.code === "invalid_file_type") return "Format non accepté : PDF, JPEG, PNG, WebP ou HEIC uniquement.";
    if (e.code === "too_many_files") return "Trop de pièces dans ce dossier (30 maximum).";
  }
  return "Échec de l'envoi du fichier.";
}

export function searchErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "rate_limited") return "Trop de recherches d'affilée, réessaie dans quelques minutes.";
    if (e.code === "invalid_query") return "Saisis au moins 3 caractères pour le nom de l'hébergement.";
  }
  return "Recherche indisponible pour le moment — saisis l'adresse à la main.";
}

export function analyseErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "rate_limited") return "Trop de lectures d'affilée, réessaie dans quelques minutes.";
    if (e.code === "pdf_unreadable") return "Ce document n'a pas pu être lu. Saisis les informations à la main.";
    if (e.code === "ocr_unavailable") return "La lecture des scans n'est pas installée sur le serveur. Saisis les informations à la main.";
    if (e.code === "unsupported_type") return "Ce format d'image n'est pas lisible (HEIC). Fais une capture d'écran ou un export en JPEG/PNG.";
  }
  return "Lecture impossible pour le moment — saisis les informations à la main.";
}

export function saveErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "invalid_dates") return "Un logement a une date de départ avant sa date d'arrivée.";
    if (e.code === "invalid_input") return "Un champ est invalide — vérifie les liens (ils doivent commencer par https://) et les dates.";
    if (e.code === "unknown_hebergement") return "Un logement a été supprimé entre-temps : recharge la page.";
  }
  return "Enregistrement impossible, réessaie.";
}

// « Pascal », « Pascal et Vincent », « Pascal, Vincent et Cyril ».
export function joinNames(names: string[]): string {
  if (names.length === 0) return "ton équipe";
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} et ${names[names.length - 1]}`;
}
