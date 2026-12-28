import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma, retryWhenBusy } from "../db.js";
import { config } from "../config.js";
import { decryptSecret, encryptSecret } from "./secretCrypto.js";

const AUTHORIZE = "https://account.withings.com/oauth2_user/authorize2";
const API = "https://wbsapi.withings.net";
const REFRESH_MARGIN_MS = 5 * 60_000;
const TYPES = { 1: "weightKg", 6: "fatPct", 76: "muscleKg" } as const;

export const withingsConfigured = () => Boolean(config.withingsClientId && config.withingsClientSecret);

export function withingsRedirectUri(): string | null {
  if (config.withingsRedirectUri) return config.withingsRedirectUri;
  return config.publicUrl ? `${config.publicUrl.replace(/\/$/, "")}/api/withings/callback` : null;
}

export class WithingsError extends Error {
  constructor(public status: number) {
    super(`Withings a répondu avec le statut ${status}`);
  }
}

// Le cookie de session est « strict » : au retour de withings.com, c'est ce `state` signé
// (valable 10 minutes) qui identifie le compte.
const sign = (payload: string) => createHmac("sha256", config.mfaEncryptionKeyHex).update(`withings-state:${payload}`).digest("base64url");

export function makeState(userId: string, now = Date.now()): string {
  const payload = `${userId}.${now + 10 * 60_000}.${randomBytes(6).toString("base64url")}`;
  return `${payload}.${sign(payload)}`;
}

export function readState(state: string, now = Date.now()): string | null {
  const i = state.lastIndexOf(".");
  if (i < 0) return null;
  const payload = state.slice(0, i);
  const given = Buffer.from(state.slice(i + 1));
  const expected = Buffer.from(sign(payload));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const [userId, exp] = payload.split(".");
  return Number(exp) > now ? userId : null;
}

export function authorizeUrl(userId: string): string | null {
  const redirect = withingsRedirectUri();
  if (!withingsConfigured() || !redirect) return null;
  const q = new URLSearchParams({ response_type: "code", client_id: config.withingsClientId!, scope: "user.metrics", redirect_uri: redirect, state: makeState(userId) });
  return `${AUTHORIZE}?${q}`;
}

// Withings répond toujours en HTTP 200 : le résultat est dans le champ `status`.
async function call<T>(path: string, params: Record<string, string>, token?: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => null)) as { status?: number; body?: T } | null;
  if (!json || json.status !== 0 || !json.body) throw new WithingsError(json?.status ?? res.status);
  return json.body;
}

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

async function tokenRequest(params: Record<string, string>) {
  const t = await call<Tokens>("/v2/oauth2", { action: "requesttoken", client_id: config.withingsClientId!, client_secret: config.withingsClientSecret!, ...params });
  return { accessToken: encryptSecret(t.access_token), refreshToken: encryptSecret(t.refresh_token), expiresAt: new Date(Date.now() + t.expires_in * 1000) };
}

// Le code d'autorisation expire au bout de 30 secondes : échange immédiat.
export async function connect(userId: string, code: string): Promise<void> {
  const data = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: withingsRedirectUri()! });
  await retryWhenBusy(() => prisma.withingsAccount.upsert({ where: { userId }, create: { userId, ...data }, update: { ...data, connectedAt: new Date() } }));
}

// Un seul rafraîchissement à la fois par compte : le refresh_token change à chaque fois.
const refreshing = new Map<string, Promise<string>>();

async function accessToken(userId: string): Promise<string | null> {
  const acc = await prisma.withingsAccount.findUnique({ where: { userId } });
  if (!acc) return null;
  if (acc.expiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS) return decryptSecret(acc.accessToken);
  let p = refreshing.get(userId);
  if (!p) {
    p = (async () => {
      const data = await tokenRequest({ grant_type: "refresh_token", refresh_token: decryptSecret(acc.refreshToken) });
      await retryWhenBusy(() => prisma.withingsAccount.update({ where: { userId }, data }));
      return decryptSecret(data.accessToken);
    })().finally(() => refreshing.delete(userId));
    refreshing.set(userId, p);
  }
  return p;
}

export interface Measure {
  at: string;
  weightKg?: number;
  fatPct?: number;
  muscleKg?: number;
}

interface MeasBody {
  measuregrps?: { date: number; measures: { type: number; value: number; unit: number }[] }[];
  more?: number;
  offset?: number;
}

// Pesées des 12 derniers mois, de la plus récente à la plus ancienne. null = non relié.
export async function measures(userId: string, now = Date.now()): Promise<Measure[] | null> {
  const token = await accessToken(userId);
  if (!token) return null;
  const out: Measure[] = [];
  let offset = 0;
  for (let page = 0; page < 10; page++) {
    const body = await call<MeasBody>(
      "/measure",
      {
        action: "getmeas",
        meastypes: Object.keys(TYPES).join(","),
        category: "1", // mesures réelles, pas les objectifs
        startdate: String(Math.floor(now / 1000) - 365 * 86_400),
        enddate: String(Math.floor(now / 1000)),
        offset: String(offset),
      },
      token,
    );
    for (const g of body.measuregrps ?? []) {
      const m: Measure = { at: new Date(g.date * 1000).toISOString() };
      for (const x of g.measures) {
        const key = TYPES[x.type as keyof typeof TYPES];
        if (key) m[key] = Math.round(x.value * 10 ** x.unit * 100) / 100;
      }
      out.push(m);
    }
    if (!body.more) break;
    offset = body.offset ?? 0;
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
