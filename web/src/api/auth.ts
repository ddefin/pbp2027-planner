// Toutes les requêtes passent par des chemins relatifs (/auth/...) : même origine
// en dev (proxy Vite) comme en prod (reverse proxy), donc pas de CORS et le cookie
// de session httpOnly part normalement avec credentials: "include".

export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    // Certains VPN laissent la demande sans réponse : on n'attend pas indéfiniment.
    ...(typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(20_000) } : {}),
    ...init,
    credentials: "include",
    // Ne force le content-type JSON que si on envoie vraiment un corps : sinon Fastify
    // rejette la requête ("Body cannot be empty when content-type is set to 'application/json'").
    headers: init?.body !== undefined ? { "content-type": "application/json", ...init?.headers } : init?.headers,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, body.error ?? "unknown_error");
  }
  return body as T;
}

// Avatar d'un membre : illustré (icône + couleur), photo, ou null (initiales).
export type AvatarData = { kind: "preset"; icon: string; color: string } | { kind: "photo"; url: string } | null;

export interface SessionInfo {
  email: string;
  prenom: string;
  isAdmin: boolean;
  avatar?: AvatarData;
}

export type LoginResult = { status: "authenticated" };

export function register(email: string, password: string, prenom: string) {
  return request<{ status: string }>("/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password, prenom }),
  });
}

export function login(email: string, password: string) {
  return request<LoginResult>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export function getSession() {
  return request<SessionInfo>("/auth/session");
}

export function logout() {
  return request<{ status: string }>("/auth/logout", { method: "POST" });
}

export function forgotPassword(email: string) {
  return request<{ status: string }>("/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function resetPassword(token: string, password: string) {
  return request<{ status: string }>("/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token, password }),
  });
}
