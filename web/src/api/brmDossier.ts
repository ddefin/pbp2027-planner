import { ApiError } from "./auth";

export type DossierStatut = "a-faire" | "en-cours" | "inscrit" | "confirme";
export type DossierFileKind = "inscription" | "hebergement" | "autre";

export interface DossierFile {
  id: string;
  kind: DossierFileKind;
  fileName: string;
  fileMimeType: string;
  createdAt: string;
}

export interface Dossier {
  id: string;
  brmEventId: string;
  inscriptionStatut: DossierStatut;
  inscriptionLien: string | null;
  inscriptionNumero: string | null;
  inscriptionNotes: string | null;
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

export function uploadDossierFile(brmEventId: string, kind: DossierFileKind, file: File) {
  const form = new FormData();
  form.append("file", file);
  return request<{ file: DossierFile }>(`/brm/${brmEventId}/dossier/files?kind=${kind}`, { method: "POST", body: form }).then(
    (r) => r.file,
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
