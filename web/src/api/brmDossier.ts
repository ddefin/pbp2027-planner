import { ApiError } from "./auth";

export type DossierStatut = "a-faire" | "en-cours" | "inscrit" | "confirme";
export type DossierFileKind = "inscription" | "hebergement" | "autre";

export interface DossierFile {
  id: string;
  kind: DossierFileKind;
  fileName: string;
  fileMimeType: string;
  // Logement auquel se rapporte une pièce d'hébergement.
  hebergementId: string | null;
  createdAt: string;
}

// Un logement (une nuit ou un séjour) du dossier.
export interface Hebergement {
  id: string;
  position: number;
  libelle: string | null;
  nom: string | null;
  adresse: string | null;
  lat: number | null;
  lon: number | null;
  arrivee: string | null;
  depart: string | null;
  lien: string | null;
  ref: string | null;
  annulation: string | null;
  notes: string | null;
  // Commun à l'équipe du brevet.
  partage: boolean;
}

// À l'enregistrement : chaîne vide = effacer la valeur.
export interface HebergementInput {
  id: string;
  partage?: never;
  libelle?: string;
  nom?: string;
  adresse?: string;
  lat?: number | null;
  lon?: number | null;
  arrivee?: string;
  depart?: string;
  lien?: string;
  ref?: string;
  annulation?: string;
  notes?: string;
}

export interface Dossier {
  id: string;
  brmEventId: string;
  inscriptionStatut: DossierStatut;
  inscriptionLien: string | null;
  inscriptionNumero: string | null;
  inscriptionNotes: string | null;
  hebergements: Hebergement[];
  // Ancien format : premier logement (gardé pour compatibilité).
  hebergementNom: string | null;
  hebergementAdresse: string | null;
  hebergementLat: number | null;
  hebergementLon: number | null;
  hebergementArrivee: string | null;
  hebergementDepart: string | null;
  hebergementLien: string | null;
  hebergementRef: string | null;
  hebergementAnnulation: string | null;
  hebergementNotes: string | null;
  files: DossierFile[];
  updatedAt: string;
}

// Champs texte du formulaire : une chaîne vide efface la valeur côté serveur.
export interface DossierInput {
  inscriptionStatut?: DossierStatut;
  inscriptionLien?: string;
  inscriptionNumero?: string;
  inscriptionNotes?: string;
  hebergements?: HebergementInput[];
  hebergementNom?: string;
  hebergementAdresse?: string;
  hebergementLat?: number | null;
  hebergementLon?: number | null;
  hebergementArrivee?: string;
  hebergementDepart?: string;
  hebergementLien?: string;
  hebergementRef?: string;
  hebergementAnnulation?: string;
  hebergementNotes?: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "include",
    headers:
      init?.body !== undefined && !(init.body instanceof FormData)
        ? { "content-type": "application/json", ...init?.headers }
        : init?.headers,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? "unknown_error");
  return body as T;
}

export function getDossier(brmEventId: string) {
  return request<{ dossier: Dossier | null }>(`/brm/${brmEventId}/dossier`).then((r) => r.dossier);
}

export function saveDossier(brmEventId: string, input: DossierInput) {
  return request<{ dossier: Dossier }>(`/brm/${brmEventId}/dossier`, { method: "PUT", body: JSON.stringify(input) }).then(
    (r) => r.dossier,
  );
}

export function uploadDossierFile(brmEventId: string, kind: DossierFileKind, file: File, hebergementId?: string) {
  const form = new FormData();
  form.append("file", file);
  const q = new URLSearchParams({ kind });
  if (hebergementId) q.set("hebergementId", hebergementId);
  return request<{ file: DossierFile }>(`/brm/${brmEventId}/dossier/files?${q}`, { method: "POST", body: form }).then((r) => r.file);
}

export function addHebergement(brmEventId: string, libelle?: string) {
  return request<{ hebergementId: string; dossier: Dossier }>(`/brm/${brmEventId}/dossier/hebergements`, {
    method: "POST",
    body: JSON.stringify(libelle ? { libelle } : {}),
  });
}

export function deleteHebergement(brmEventId: string, hebergementId: string) {
  return request<{ dossier: Dossier }>(`/brm/${brmEventId}/dossier/hebergements/${hebergementId}`, { method: "DELETE" }).then(
    (r) => r.dossier,
  );
}

export function deleteDossierFile(brmEventId: string, fileId: string) {
  return request<void>(`/brm/${brmEventId}/dossier/files/${fileId}`, { method: "DELETE" });
}

export function dossierFileUrl(brmEventId: string, fileId: string) {
  return `/api/brm/${brmEventId}/dossier/files/${fileId}`;
}

export interface PlaceSuggestion {
  label: string;
  adresse: string;
  lat: number;
  lon: number;
}

export function searchHebergement(brmEventId: string, q: string) {
  return request<{ resultats: PlaceSuggestion[] }>(
    `/brm/${brmEventId}/dossier/hebergement/recherche?q=${encodeURIComponent(q)}`,
  ).then((r) => r.resultats);
}

export interface BookingSuggestions {
  hebergementNom?: string;
  hebergementAdresse?: string;
  hebergementArrivee?: string;
  hebergementDepart?: string;
  hebergementRef?: string;
  hebergementAnnulation?: string;
}

export function analyseDossierFile(brmEventId: string, fileId: string) {
  return request<{ suggestions: BookingSuggestions; textFound: boolean; ocr: boolean }>(
    `/brm/${brmEventId}/dossier/files/${fileId}/analyse`,
    { method: "POST" },
  );
}

export function setHebergementPartage(brmEventId: string, hebergementId: string, partage: boolean) {
  return request<{ dossier: Dossier }>(`/brm/${brmEventId}/dossier/hebergements/${hebergementId}/partage`, {
    method: "PUT",
    body: JSON.stringify({ partage }),
  }).then((r) => r.dossier);
}
