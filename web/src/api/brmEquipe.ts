import { ApiError, type AvatarData } from "./auth";
import type { DossierFile, Hebergement, HebergementInput } from "./brmDossier";

export interface EquipeMembre {
  id: string;
  prenom: string;
  avatar?: AvatarData;
  moi: boolean;
}

export interface Organisation {
  rdvDate: string | null;
  rdvHeure: string | null;
  rdvLieu: string | null;
  departHeure: string | null;
  departAdresse: string | null;
  transport: string | null;
  notes: string | null;
}

// Logement commun d'un coéquipier, avec ses pièces.
export interface HebergementCommun extends Hebergement {
  proprietaire: string;
  files: (DossierFile & { canDelete: boolean })[];
}

export interface Equipe {
  id: string;
  membres: EquipeMembre[];
  organisation: Organisation;
  modifiePar: string | null;
  modifieLe: string;
  hebergements: HebergementCommun[];
}

export interface Candidat {
  id: string;
  prenom: string;
  avatar?: AvatarData;
  surCeBrevet: boolean;
  dejaEnEquipe: boolean;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "include",
    headers: init?.body !== undefined ? { "content-type": "application/json", ...init?.headers } : init?.headers,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? "unknown_error");
  return body as T;
}

export const getEquipe = (key: string) => request<{ equipe: Equipe | null }>(`/brm/${key}/equipe`).then((r) => r.equipe);
export const getCandidats = (key: string) => request<{ candidats: Candidat[] }>(`/brm/${key}/equipe/candidats`).then((r) => r.candidats);
export const inviter = (key: string, userId: string) =>
  request<{ equipe: Equipe }>(`/brm/${key}/equipe/membres`, { method: "POST", body: JSON.stringify({ userId }) }).then((r) => r.equipe);
export const quitterEquipe = (key: string) => request<void>(`/brm/${key}/equipe/membres/moi`, { method: "DELETE" });
export const saveOrganisation = (key: string, patch: Partial<Record<keyof Organisation, string>>) =>
  request<{ equipe: Equipe }>(`/brm/${key}/equipe`, { method: "PUT", body: JSON.stringify(patch) }).then((r) => r.equipe);
export const saveHebergementCommun = (key: string, id: string, patch: Omit<Partial<HebergementInput>, "id">) =>
  request<{ equipe: Equipe }>(`/brm/${key}/equipe/hebergements/${id}`, { method: "PUT", body: JSON.stringify(patch) }).then((r) => r.equipe);
