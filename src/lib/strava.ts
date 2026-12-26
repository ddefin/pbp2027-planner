import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isDbBusy, prisma, retryWhenBusy } from "../db.js";
import { config } from "../config.js";
import { decryptSecret, encryptSecret } from "./secretCrypto.js";
import { estimateLoad, estimateZone, type AthleteSettings } from "./stravaMetrics.js";

const OAUTH = "https://www.strava.com/oauth";
const API = "https://www.strava.com/api/v3";
export const STRAVA_SCOPES = "read,activity:read_all,profile:read_all";
const HISTORY_DAYS = 400; // de quoi calculer l'année en cours et la forme (42 j) en début d'année
const MAX_PAGES = 6;
const REFRESH_MARGIN_MS = 5 * 60_000;
const SYNC_COOLDOWN_MS = 60_000;

export const stravaConfigured = () => Boolean(config.stravaClientId && config.stravaClientSecret);

export function redirectUri(): string | null {
  if (config.stravaRedirectUri) return config.stravaRedirectUri;
  return config.publicUrl ? `${config.publicUrl.replace(/\/$/, "")}/api/strava/callback` : null;
}

// ─── État OAuth : jeton signé (le cookie de session est « strict », il n'accompagne pas le
// retour depuis strava.com ; c'est donc le `state` qui identifie le compte, et il ne peut
// être ni forgé ni rejoué après 10 minutes) ───

function sign(payload: string): string {
  return createHmac("sha256", config.mfaEncryptionKeyHex).update(`strava-state:${payload}`).digest("base64url");
}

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
  const redirect = redirectUri();
  if (!stravaConfigured() || !redirect) return null;
  const q = new URLSearchParams({
    client_id: config.stravaClientId!,
    redirect_uri: redirect,
    response_type: "code",
    approval_prompt: "auto",
    scope: STRAVA_SCOPES,
    state: makeState(userId),
  });
  return `${OAUTH}/authorize?${q}`;
}

// ─── Jetons ───

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_at: number; // epoch secondes
  athlete?: { id: number; firstname?: string; lastname?: string; profile?: string };
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${OAUTH}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.stravaClientId!, client_secret: config.stravaClientSecret!, ...params }),
  });
  if (!res.ok) {
    // Application pas encore autorisée pour plus d'un sportif : Strava refuse l'échange
    // pour les comptes au-delà de la capacité (403 / message « limit … exceeded »).
    const text = await res.text().catch(() => "");
    const limit = res.status === 403 || /limit|exceed|capacity/i.test(text);
    throw new StravaError(`Strava a refusé l'échange de jeton (HTTP ${res.status})`, res.status, limit ? "athlete_limit" : undefined);
  }
  return (await res.json()) as TokenResponse;
}

export class StravaError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

export const exchangeCode = (code: string) => tokenRequest({ code, grant_type: "authorization_code" });

// Jeton d'accès valide : renouvelé automatiquement quand il expire dans moins de 5 min
// (durée de vie 6 h). Strava peut renvoyer un NOUVEAU refresh_token : toujours stocker le dernier.
export async function validAccessToken(userId: string, now = Date.now()): Promise<string> {
  const acc = await prisma.stravaAccount.findUnique({ where: { userId } });
  if (!acc) throw new StravaError("Compte Strava non lié", 404);
  if (acc.expiresAt.getTime() - now > REFRESH_MARGIN_MS) return decryptSecret(acc.accessToken);
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: decryptSecret(acc.refreshToken) }).catch(async (err) => {
    if (err instanceof StravaError && (err.status === 400 || err.status === 401)) {
      // Autorisation retirée côté Strava : on le note, le sportif devra se reconnecter.
      await prisma.stravaAccount.update({ where: { userId }, data: { lastSyncError: "Autorisation Strava expirée ou révoquée : reconnecte ton compte." } });
    }
    throw err;
  });
  // Le nouveau refresh_token remplace l'ancien chez Strava : le perdre obligerait à se reconnecter.
  const data = { accessToken: encryptSecret(t.access_token), refreshToken: encryptSecret(t.refresh_token), expiresAt: new Date(t.expires_at * 1000) };
  await retryWhenBusy(() => prisma.stravaAccount.update({ where: { userId }, data }));
  return t.access_token;
}

// ─── Quota Strava réellement consommé (en-têtes de chaque réponse) ───
// X-RateLimit-Usage: "12,345" (15 min, jour) et X-RateLimit-Limit: "100,1000". Strava publie
// aussi des en-têtes X-ReadRateLimit-* pour les lectures : on garde la plus forte proportion.
const quota = { shortRatio: 0, dailyRatio: 0, at: 0, day: "" };

function readQuota(h: Headers, now = Date.now()) {
  const pair = (v: string | null) => (v ? v.split(",").map((x) => Number(x.trim())) : null);
  let short = 0;
  let daily = 0;
  for (const prefix of ["X-RateLimit", "X-ReadRateLimit"]) {
    const used = pair(h.get(`${prefix}-Usage`));
    const limit = pair(h.get(`${prefix}-Limit`));
    if (!used || !limit || used.length < 2 || limit.length < 2) continue;
    if (limit[0] > 0) short = Math.max(short, used[0] / limit[0]);
    if (limit[1] > 0) daily = Math.max(daily, used[1] / limit[1]);
  }
  if (short || daily) Object.assign(quota, { shortRatio: short, dailyRatio: daily, at: now, day: new Date(now).toISOString().slice(0, 10) });
}

// Proportion consommée, en tenant compte des remises à zéro (15 min, minuit UTC).
export function quotaUsage(now = Date.now()): { short: number; daily: number } {
  const fresh = now - quota.at < 15 * 60_000;
  const sameDay = quota.day === new Date(now).toISOString().slice(0, 10);
  return { short: fresh ? quota.shortRatio : 0, daily: sameDay ? quota.dailyRatio : 0 };
}
export function resetQuotaForTests() {
  Object.assign(quota, { shortRatio: 0, dailyRatio: 0, at: 0, day: "" });
}

// Les identifiants d'efforts de segments dépassent 2^53 : JSON.parse les arrondit, et deux
// efforts d'une même sortie peuvent alors recevoir le même numéro (doublon refusé par la
// base). On les lit donc comme du texte.
export function parseStravaJson<T>(text: string): T {
  return JSON.parse(text.replace(/("(?:id|\w+_id)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"')) as T;
}

async function api<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
  readQuota(res.headers);
  if (res.status === 429) throw new StravaError("Limite de requêtes Strava atteinte : réessaie dans quelques minutes.", 429);
  if (!res.ok) throw new StravaError(`Strava a répondu HTTP ${res.status}`, res.status);
  return parseStravaJson<T>(await res.text());
}

// ─── Connexion / déconnexion ───

export async function saveConnection(userId: string, t: TokenResponse, scope: string): Promise<void> {
  const a = t.athlete;
  const data = {
    athleteId: String(a?.id ?? ""),
    athleteName: [a?.firstname, a?.lastname].filter(Boolean).join(" ") || "Sportif Strava",
    profilePhoto: a?.profile && a.profile.startsWith("http") ? a.profile : null,
    accessToken: encryptSecret(t.access_token),
    refreshToken: encryptSecret(t.refresh_token),
    expiresAt: new Date(t.expires_at * 1000),
    scope,
    lastSyncError: null,
  };
  // Un compte Strava ne peut être lié qu'à un seul compte de l'app.
  await prisma.stravaAccount.deleteMany({ where: { athleteId: data.athleteId, NOT: { userId } } });
  await prisma.stravaAccount.upsert({ where: { userId }, create: { userId, ...data }, update: data });
}

// Révocation propre : POST /oauth/deauthorize invalide le jeton côté Strava, puis on efface
// tout ce qui vient de Strava (jetons, activités). Même si Strava est injoignable, les
// données locales sont supprimées (le droit à l'effacement prime).
export async function disconnect(userId: string): Promise<{ revoked: boolean }> {
  let revoked = false;
  try {
    const token = await validAccessToken(userId);
    const res = await fetch(`${OAUTH}/deauthorize`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ access_token: token }),
    });
    revoked = res.ok;
  } catch {
    revoked = false;
  }
  await purgeLocal(userId);
  return { revoked };
}

export async function purgeLocal(userId: string): Promise<void> {
  await prisma.stravaSegmentEffort.deleteMany({ where: { userId } });
  await prisma.stravaActivity.deleteMany({ where: { userId } });
  await prisma.stravaAccount.deleteMany({ where: { userId } });
}

// ─── Synchronisation ───

interface StravaSummary {
  id: number;
  name: string;
  sport_type?: string;
  type?: string;
  start_date: string;
  start_date_local: string;
  distance: number;
  moving_time: number;
  elapsed_time?: number;
  total_elevation_gain: number;
  average_heartrate?: number;
  max_heartrate?: number;
  average_watts?: number;
  weighted_average_watts?: number;
  average_speed?: number;
  max_speed?: number;
  achievement_count?: number;
  pr_count?: number;
  trainer?: boolean;
}

// Détail d'une sortie (/activities/{id}) : on n'en garde que les efforts de segments.
interface StravaSegmentEffortRaw {
  id: number | string;
  elapsed_time: number;
  start_date_local: string;
  pr_rank?: number | null;
  kom_rank?: number | null;
  segment?: { id: number | string; name?: string; distance?: number; average_grade?: number; climb_category?: number; city?: string | null };
}
interface StravaDetailed extends StravaSummary {
  segment_efforts?: StravaSegmentEffortRaw[];
}

const isRide = (a: StravaSummary) => /ride/i.test(a.sport_type ?? a.type ?? "");

function settingsOf(acc: { ftp: number | null; maxHr: number | null; hrZones: string | null }): AthleteSettings {
  return { ftp: acc.ftp, maxHr: acc.maxHr, hrZones: acc.hrZones ? (JSON.parse(acc.hrZones) as [number, number][]) : null };
}

function activityUpsert(userId: string, a: StravaSummary, settings: AthleteSettings) {
  const inp = { movingSec: a.moving_time, avgHr: a.average_heartrate ?? null, avgWatts: a.average_watts ?? null, weightedWatts: a.weighted_average_watts ?? null };
  const data = {
    userId,
    name: a.name.slice(0, 200),
    sportType: a.sport_type ?? a.type ?? "Ride",
    startDate: new Date(a.start_date),
    startLocal: new Date(a.start_date_local),
    distanceM: a.distance,
    movingSec: a.moving_time,
    elevationM: a.total_elevation_gain ?? 0,
    avgHr: inp.avgHr,
    maxHr: a.max_heartrate ?? null,
    avgWatts: inp.avgWatts,
    weightedWatts: inp.weightedWatts,
    avgSpeedMs: a.average_speed ?? null,
    maxSpeedMs: a.max_speed ?? null,
    elapsedSec: a.elapsed_time ?? null,
    achievementCount: a.achievement_count ?? 0,
    prCount: a.pr_count ?? 0,
    load: estimateLoad(inp, settings),
    zone: estimateZone(inp, settings),
  };
  return prisma.stravaActivity.upsert({ where: { id: String(a.id) }, create: { id: String(a.id), ...data }, update: data });
}

// Écriture groupée : UNE transaction par lot de 100 sorties. Une écriture par sortie
// coûtait une synchronisation disque chacune (plusieurs secondes sur le disque d'un NAS
// pour une année d'activités).
async function saveActivities(userId: string, rides: StravaSummary[], settings: AthleteSettings): Promise<void> {
  for (let i = 0; i < rides.length; i += 100) {
    await prisma.$transaction(rides.slice(i, i + 100).map((a) => activityUpsert(userId, a, settings)));
  }
}

type RawTotals = { count?: number; distance?: number; moving_time?: number; elevation_gain?: number };
type RawStats = { biggest_ride_distance?: number | null; biggest_climb_elevation_gain?: number | null; all_ride_totals?: RawTotals; ytd_ride_totals?: RawTotals };
export interface AllTimeStats {
  biggestRideM: number | null;
  biggestClimbM: number | null;
  all: { count: number; distanceM: number; movingSec: number; elevationM: number } | null;
}
function pickStats(s: RawStats): AllTimeStats {
  const t = s.all_ride_totals;
  return {
    biggestRideM: s.biggest_ride_distance ?? null,
    biggestClimbM: s.biggest_climb_elevation_gain ?? null,
    all: t ? { count: t.count ?? 0, distanceM: t.distance ?? 0, movingSec: t.moving_time ?? 0, elevationM: t.elevation_gain ?? 0 } : null,
  };
}

async function refreshAthlete(userId: string, token: string, batchMaxHr = 0): Promise<AthleteSettings> {
  const [athlete, zones] = await Promise.all([
    api<{ id?: number; ftp?: number | null; profile?: string; firstname?: string; lastname?: string }>(token, "/athlete").catch(() => null),
    api<{ heart_rate?: { zones?: { min: number; max: number }[] } }>(token, "/athlete/zones").catch(() => null),
  ]);
  // Records « depuis toujours » (l'historique synchronisé ne couvre que 13 mois).
  const stats = athlete?.id ? await api<RawStats>(token, `/athletes/${athlete.id}/stats`).catch(() => null) : null;
  const hz = zones?.heart_rate?.zones?.map((z) => [z.min, z.max] as [number, number]) ?? null;
  // FC max observée sur la période récente seulement : une valeur aberrante d'il y a des
  // années (capteur défaillant) ne doit pas fausser les zones actuelles.
  const observed = await prisma.stravaActivity.aggregate({ where: { userId, startDate: { gte: new Date(Date.now() - HISTORY_DAYS * 86_400_000) } }, _max: { maxHr: true } });
  const maxHr = Math.round(Math.max(observed._max.maxHr ?? 0, batchMaxHr, hz?.[hz.length - 1]?.[0] ?? 0)) || null;
  await prisma.stravaAccount.update({
    where: { userId },
    data: {
      ftp: athlete?.ftp ?? null,
      maxHr,
      hrZones: hz ? JSON.stringify(hz) : null,
      ...(stats ? { allTimeStats: JSON.stringify(pickStats(stats)) } : {}),
      ...(athlete?.profile?.startsWith("http") ? { profilePhoto: athlete.profile } : {}),
      ...(athlete?.firstname ? { athleteName: [athlete.firstname, athlete.lastname].filter(Boolean).join(" ") } : {}),
    },
  });
  return { ftp: athlete?.ftp ?? null, maxHr, hrZones: hz };
}

// ─── Segments : PR, KOM/QOM, Top 10 ───

// Sorties analysées par passage : le détail coûte 1 requête par sortie, sur un quota
// partagé par toute l'appli (100 / 15 min, 1 000 / jour). L'historique est rattrapé en
// quelques passages (bouton « Synchroniser », synchro toutes les 6 h, webhook).
export const SEGMENT_BUDGET = 25;

async function saveEfforts(userId: string, a: StravaDetailed): Promise<void> {
  const ranked = (a.segment_efforts ?? []).filter((e) => (e.pr_rank ?? 0) > 0 || (e.kom_rank ?? 0) > 0);
  const keep = [...new Map(ranked.map((e) => [String(e.id), e])).values()];
  const activityId = String(a.id);
  await prisma.$transaction([
    prisma.stravaSegmentEffort.deleteMany({ where: { activityId } }),
    ...keep.map((e) =>
      prisma.stravaSegmentEffort.create({
        data: {
          id: String(e.id),
          userId,
          activityId,
          segmentId: String(e.segment?.id ?? ""),
          segmentName: (e.segment?.name ?? "Segment").slice(0, 200),
          distanceM: e.segment?.distance ?? 0,
          avgGradePct: e.segment?.average_grade ?? null,
          climbCategory: e.segment?.climb_category ?? null,
          city: e.segment?.city ? e.segment.city.slice(0, 100) : null,
          elapsedSec: e.elapsed_time,
          startLocal: new Date(e.start_date_local),
          prRank: e.pr_rank && e.pr_rank > 0 ? e.pr_rank : null,
          komRank: e.kom_rank && e.kom_rank > 0 ? e.kom_rank : null,
        },
      }),
    ),
    prisma.stravaActivity.update({ where: { id: activityId }, data: { detailFetchedAt: new Date() } }),
  ]);
}

export const DETAIL_MAX_TRIES = 5;
const DETAIL_RETRY_MS = 24 * 3_600_000;
const MAX_FAILURES_IN_A_ROW = 3;

// Sorties à trophées dont le détail reste à lire maintenant. Celles qui ont échoué
// attendent un jour, et sont abandonnées après DETAIL_MAX_TRIES essais.
const detailTodo = (userId: string, now = Date.now()) => ({
  userId,
  achievementCount: { gt: 0 },
  detailFetchedAt: null,
  detailTries: { lt: DETAIL_MAX_TRIES },
  OR: [{ detailTriedAt: null }, { detailTriedAt: { lt: new Date(now - DETAIL_RETRY_MS) } }],
});

// Lit le détail des sorties à trophées pas encore analysées, des plus récentes aux plus
// anciennes. S'arrête au premier refus de quota (429) : la suite viendra au prochain passage.
// Une sortie en échec n'empêche JAMAIS de lire les suivantes.
export async function fetchSegmentDetails(
  userId: string,
  budget = SEGMENT_BUDGET,
  token?: string,
  stop: () => boolean = () => false,
): Promise<{ fetched: number; remaining: number; throttled: boolean; requests: number }> {
  const todo = await prisma.stravaActivity.findMany({
    where: detailTodo(userId),
    orderBy: { startDate: "desc" },
    select: { id: true },
  });
  let fetched = 0;
  let handled = 0; // lues, introuvables (404) ou mises de côté
  let failures = 0; // échecs d'affilée : Strava ou la base sont sans doute indisponibles
  let throttled = false;
  let requests = 0;
  if (todo.length && budget > 0) {
    const tk = token ?? (await validAccessToken(userId));
    for (const { id } of todo.slice(0, budget)) {
      if (stop()) {
        throttled = true;
        break;
      }
      requests++;
      try {
        const a = await api<StravaDetailed>(tk, `/activities/${id}`);
        await saveEfforts(userId, a);
        fetched++;
        handled++;
        failures = 0;
      } catch (err) {
        if (err instanceof StravaError && err.status === 429) {
          throttled = true;
          break;
        }
        // Autorisation refusée : concerne tout le compte, pas cette sortie.
        if (err instanceof StravaError && err.status === 401) throw err;
        // Sortie supprimée ou devenue privée : on ne la redemande pas indéfiniment.
        if (err instanceof StravaError && err.status === 404) {
          await prisma.stravaActivity.update({ where: { id }, data: { detailFetchedAt: new Date() } });
          handled++;
          continue;
        }
        console.error(`[strava] segments de la sortie ${id} non lus :`, err instanceof Error ? err.message : err);
        if (isDbBusy(err)) break;
        await prisma.stravaActivity.update({ where: { id }, data: { detailTries: { increment: 1 }, detailTriedAt: new Date() } });
        handled++;
        if (++failures >= MAX_FAILURES_IN_A_ROW) break;
      }
    }
  }
  return { fetched, remaining: todo.length - handled, throttled, requests };
}

// ─── Rattrapage de tout l'historique (records, KOM, Top 10 depuis la première sortie) ───

// Requêtes de rattrapage par heure pour TOUTE l'appli (≈ 600 / jour sur 1 000 autorisées),
// et seuils de consommation réelle au-delà desquels on laisse la place aux synchros normales.
export const BACKFILL_BUDGET_PER_HOUR = 25;
export const BACKFILL_MAX_SHORT = 0.6;
export const BACKFILL_MAX_DAILY = 0.7;
export const quotaTooHigh = () => {
  const q = quotaUsage();
  return q.short > BACKFILL_MAX_SHORT || q.daily > BACKFILL_MAX_DAILY;
};

// Un passage pour un compte : une page de sorties plus anciennes (tant que l'historique
// n'est pas fini), puis le détail des sorties à trophées. Retourne les requêtes utilisées.
export async function backfillHistory(userId: string, budget: number, stop: () => boolean = quotaTooHigh): Promise<{ requests: number; historyDone: boolean; throttled: boolean }> {
  const acc = await prisma.stravaAccount.findUnique({ where: { userId } });
  if (!acc || budget <= 0) return { requests: 0, historyDone: Boolean(acc?.historyDoneAt), throttled: false };
  const token = await validAccessToken(userId);
  let requests = 0;
  let historyDone = Boolean(acc.historyDoneAt);
  if (!historyDone && !stop()) {
    const oldest = await prisma.stravaActivity.findFirst({ where: { userId }, orderBy: { startDate: "asc" }, select: { startDate: true } });
    const before = acc.historyBefore ?? oldest?.startDate ?? new Date();
    requests++;
    let page: StravaSummary[];
    try {
      page = await api<StravaSummary[]>(token, `/athlete/activities?before=${Math.floor(before.getTime() / 1000)}&per_page=200`);
    } catch (err) {
      if (err instanceof StravaError && err.status === 429) return { requests, historyDone, throttled: true };
      throw err;
    }
    await saveActivities(userId, page.filter(isRide), settingsOf(acc));
    const minStart = page.reduce<Date | null>((m, a) => {
      const d = new Date(a.start_date);
      return !m || d < m ? d : m;
    }, null);
    if (page.length < 200) {
      historyDone = true;
      const first = await prisma.stravaActivity.findFirst({ where: { userId }, orderBy: { startDate: "asc" }, select: { startDate: true } });
      await prisma.stravaAccount.update({ where: { userId }, data: { historyDoneAt: new Date(), historyBefore: minStart ?? before, firstRideAt: first?.startDate ?? null } });
    } else {
      await prisma.stravaAccount.update({ where: { userId }, data: { historyBefore: minStart ?? before } });
    }
  }
  const seg = await fetchSegmentDetails(userId, budget - requests, token, stop);
  return { requests: requests + seg.requests, historyDone, throttled: seg.throttled };
}

let backfillTurn = 0;

// Tâche horaire : les comptes encore incomplets sont servis à tour de rôle, dans la limite
// du budget horaire et du quota réellement consommé. Jamais d'exception.
export async function backfillAll(budget = BACKFILL_BUDGET_PER_HOUR, stop: () => boolean = quotaTooHigh): Promise<number> {
  if (!stravaConfigured()) return 0;
  const accounts = await prisma.stravaAccount.findMany({ select: { userId: true, historyDoneAt: true }, orderBy: { connectedAt: "asc" } });
  const pending: string[] = [];
  for (const a of accounts) {
    const segs = await prisma.stravaActivity.count({ where: detailTodo(a.userId) });
    if (!a.historyDoneAt || segs > 0) pending.push(a.userId);
  }
  if (!pending.length) return 0;
  const start = backfillTurn++ % pending.length;
  const order = [...pending.slice(start), ...pending.slice(0, start)];
  const share = Math.max(3, Math.ceil(budget / order.length));
  let left = budget;
  for (const userId of order) {
    if (left <= 0 || stop()) break;
    try {
      const r = await backfillHistory(userId, Math.min(share, left), stop);
      left -= r.requests;
      if (r.throttled) break;
    } catch (err) {
      console.error("[strava] rattrapage de l'historique :", err instanceof Error ? err.message : err);
    }
  }
  return budget - left;
}

export function syncErrorMessage(err: unknown): string {
  if (err instanceof StravaError) return err.message;
  if (isDbBusy(err)) return "Le serveur était occupé. Rien n'est perdu : relance la synchronisation dans quelques minutes.";
  return "La synchronisation n'a pas abouti. Réessaie dans quelques minutes.";
}

// Comptes en cours de synchronisation (une seule instance du serveur) : l'interface s'en
// sert pour savoir s'il faut encore attendre des données.
const syncing = new Set<string>();
export const isSyncing = (userId: string) => syncing.has(userId);

// Synchronisation des `days` derniers jours (par défaut tout l'historique utile). Cooldown
// d'une minute (bouton « Synchroniser » martelé) sauf `force`. Jamais d'exception :
// l'erreur est mémorisée sur le compte pour être affichée.
export async function syncAccount(userId: string, opts: { force?: boolean; now?: Date; days?: number } = {}): Promise<{ ok: boolean; synced: number; error?: string; throttled?: boolean }> {
  const now = opts.now ?? new Date();
  const acc = await prisma.stravaAccount.findUnique({ where: { userId } });
  if (!acc) return { ok: false, synced: 0, error: "Compte Strava non lié" };
  if (!opts.force && acc.lastSyncAt && now.getTime() - acc.lastSyncAt.getTime() < SYNC_COOLDOWN_MS) return { ok: true, synced: 0, throttled: true };
  syncing.add(userId);
  try {
    const token = await validAccessToken(userId, now.getTime());
    const after = Math.floor((now.getTime() - (opts.days ?? HISTORY_DAYS) * 86_400_000) / 1000);
    const page = (n: number) => api<StravaSummary[]>(token, `/athlete/activities?after=${after}&per_page=200&page=${n}`);
    const all: StravaSummary[] = [...(await page(1))];
    for (let n = 2; n <= MAX_PAGES && all.length === (n - 1) * 200; n++) all.push(...(await page(n)));
    const rides = all.filter(isRide);
    const settings = await refreshAthlete(userId, token, Math.max(0, ...rides.map((r) => r.max_heartrate ?? 0)));
    await saveActivities(userId, rides, settings);
    // Segments : en complément, jamais bloquant pour le reste de la synchro.
    await fetchSegmentDetails(userId, SEGMENT_BUDGET, token).catch((err) => console.error("[strava] segments non lus :", err instanceof Error ? err.message : err));
    await prisma.stravaAccount.update({ where: { userId }, data: { lastSyncAt: now, lastSyncError: null } });
    return { ok: true, synced: rides.length };
  } catch (err) {
    const message = syncErrorMessage(err);
    // Le détail technique va dans le journal du serveur, jamais à l'écran.
    if (!(err instanceof StravaError)) console.error("[strava] synchronisation :", err);
    await prisma.stravaAccount.update({ where: { userId }, data: { lastSyncAt: now, lastSyncError: message } }).catch(() => undefined);
    return { ok: false, synced: 0, error: message };
  } finally {
    syncing.delete(userId);
  }
}

// À la connexion : d'abord les 8 dernières semaines (une seule requête, le tableau de bord
// s'affiche en une à deux secondes), puis tout l'historique en arrière-plan.
export async function initialSync(userId: string): Promise<void> {
  syncing.add(userId);
  try {
    const quick = await syncAccount(userId, { force: true, days: 60 });
    syncing.add(userId); // reste « en cours » entre les deux passes
    if (quick.ok) await syncAccount(userId, { force: true });
  } finally {
    syncing.delete(userId);
  }
}

// Webhook : une activité créée/modifiée est relue seule (1 requête), une supprimée est effacée.
export async function syncOneActivity(athleteId: string, activityId: string, aspect: "create" | "update" | "delete"): Promise<{ userId: string; created: boolean } | null> {
  const acc = await prisma.stravaAccount.findUnique({ where: { athleteId } });
  if (!acc) return null;
  if (aspect === "delete") {
    await prisma.stravaActivity.deleteMany({ where: { id: activityId, userId: acc.userId } });
    return { userId: acc.userId, created: false };
  }
  try {
    const token = await validAccessToken(acc.userId);
    // La réponse de /activities/{id} est déjà le DÉTAIL : segments enregistrés sans requête en plus.
    const a = await api<StravaDetailed>(token, `/activities/${activityId}`);
    if (!isRide(a)) return null;
    await activityUpsert(acc.userId, a, settingsOf(acc));
    if (a.segment_efforts) await saveEfforts(acc.userId, a);
    return { userId: acc.userId, created: aspect === "create" };
  } catch (err) {
    console.error("[strava] activité non synchronisée :", err instanceof Error ? err.message : err);
    return null;
  }
}

// Synchronise tous les comptes (toutes les 6 h) : filet de sécurité si un webhook est manqué
// et renouvellement régulier des jetons.
export async function syncAllAccounts(): Promise<number> {
  if (!stravaConfigured()) return 0;
  const accounts = await prisma.stravaAccount.findMany({ select: { userId: true } });
  let ok = 0;
  for (const a of accounts) if ((await syncAccount(a.userId, { force: true })).ok) ok++;
  return ok;
}

export { settingsOf };

// ─── Abonnement webhook (une fois par application Strava) ───

export async function ensureWebhookSubscription(): Promise<"created" | "exists" | "skipped" | "error"> {
  const verify = config.stravaWebhookVerifyToken;
  const base = config.publicUrl;
  if (!stravaConfigured() || !verify || !base) return "skipped";
  const callback = `${base.replace(/\/$/, "")}/api/strava/webhook`;
  try {
    const q = new URLSearchParams({ client_id: config.stravaClientId!, client_secret: config.stravaClientSecret! });
    const list = await fetch(`${API}/push_subscriptions?${q}`);
    if (list.ok) {
      const subs = (await list.json()) as { callback_url: string }[];
      if (subs.some((s) => s.callback_url === callback)) return "exists";
    }
    const res = await fetch(`${API}/push_subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: config.stravaClientId!, client_secret: config.stravaClientSecret!, callback_url: callback, verify_token: verify }),
    });
    return res.ok ? "created" : "error";
  } catch {
    return "error";
  }
}
