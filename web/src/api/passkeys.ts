import { WebAuthnAbortService, WebAuthnError, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { ApiError } from "./auth";
import { setPasskeyUsedHere } from "../lib/device";

export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  synced: boolean; // synchronisée (trousseau iCloud, Google…) : utilisable sur tes autres appareils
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

// L'utilisateur a fermé la fenêtre Face ID / Touch ID (ou le délai est passé) : pas une erreur à afficher.
export function isCancelled(e: unknown): boolean {
  const name = e instanceof WebAuthnError ? (e.cause as Error | undefined)?.name : (e as Error | undefined)?.name;
  return name === "NotAllowedError" || name === "AbortError" || (e instanceof WebAuthnError && e.code === "ERROR_CEREMONY_ABORTED");
}

export function isAlreadyRegistered(e: unknown): boolean {
  return (e instanceof WebAuthnError && e.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") || (e as Error | undefined)?.name === "InvalidStateError";
}

export const listPasskeys = () => request<{ passkeys: Passkey[] }>("/auth/passkeys").then((r) => r.passkeys);

export async function addPasskey(name?: string): Promise<Passkey> {
  const { options } = await request<{ options: Parameters<typeof startRegistration>[0]["optionsJSON"] }>("/auth/passkeys/register/options", { method: "POST" });
  const response = await startRegistration({ optionsJSON: options });
  const { passkey } = await request<{ passkey: Passkey }>("/auth/passkeys/register/verify", { method: "POST", body: JSON.stringify({ response, ...(name ? { name } : {}) }) });
  setPasskeyUsedHere(true);
  return passkey;
}

export const renamePasskey = (id: string, name: string) => request<void>(`/auth/passkeys/${id}`, { method: "PATCH", body: JSON.stringify({ name }) });
export const deletePasskey = (id: string) => request<void>(`/auth/passkeys/${id}`, { method: "DELETE" });

// Connexion. `autofill` : proposée par le clavier / le champ e-mail (iPhone, Chrome…) sans clic.
let clicked = false; // un appui sur le bouton est en cours : il a priorité sur l'autoremplissage
export async function loginWithPasskey(autofill = false): Promise<void> {
  if (autofill) return authenticate(true);
  clicked = true;
  // Libère tout de suite la demande d'autoremplissage : iOS n'en accepte qu'une à la fois.
  WebAuthnAbortService.cancelCeremony();
  try {
    await authenticate(false);
  } finally {
    clicked = false;
  }
}

async function authenticate(autofill: boolean): Promise<void> {
  const { options, flowId } = await request<{ options: Parameters<typeof startAuthentication>[0]["optionsJSON"]; flowId: string }>(
    "/auth/passkeys/login/options",
    { method: "POST" },
  );
  if (autofill && clicked) throw new DOMException("Remplacé par un appui sur le bouton", "AbortError");
  const response = await startAuthentication({ optionsJSON: options, useBrowserAutofill: autofill });
  await request("/auth/passkeys/login/verify", { method: "POST", body: JSON.stringify({ flowId, response }) });
  setPasskeyUsedHere(true);
}
