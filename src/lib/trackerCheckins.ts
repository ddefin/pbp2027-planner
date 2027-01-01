import { z } from "zod";
import { prisma } from "../db.js";
import { config } from "../config.js";
import { isTrackerUrl } from "../shared/trackerUrl.js";
import { projectFirstPassage, projectOntoRoute, type RoutePoint } from "./geo.js";
import { decodeRoadbookPoints, linksLine, recordCheckin, roadbookMeta } from "./roadbookSituation.js";
import { escapeHtml, sendTelegram } from "./telegram.js";
import { isAlertDue, markAlertSent } from "./alertState.js";

// Pointage automatique par le tracker GPS : quand le roadbook porte un lien de suivi
// lameteoducyclo.fr (champ « LiveTrack »), le serveur lit ce lien pendant le brevet et pointe à
// la place du randonneur — départ, contrôles, repos à l'étape, arrivée. Tout le reste (résumé
// sur le canal, barrières, météo, silence) suit le circuit habituel des pointages.
// On ne lit que ce que voit un invité : la zone privée du cycliste est déjà masquée à la source.

const API = "https://yqnwmujxpljskdphzykc.supabase.co/rest/v1/rpc/t1000e_suivi";
const API_KEY = "sb_publishable_7kTx34QgpiB0oB-MIZLuWQ_evu2y_03"; // clé publique, celle de la page de suivi

const ON_ROUTE_M = 200;
const REGULAR_MS = 20 * 60_000; // pointage silencieux, pour garder la page et les alertes à jour
const BEFORE_START_S = 15 * 60;
const CONTROL_RADIUS_KM = 0.3;

const suiviSchema = z.object({
  acces: z.literal(true),
  messages: z.array(z.tuple([z.number(), z.string()])).catch([]),
  etapes: z.array(z.tuple([z.string(), z.number(), z.number().nullable(), z.number().nullable()])).catch([]),
  points: z.array(z.tuple([z.number(), z.number(), z.number(), z.number().nullable()])),
});
export type TrackerData = z.infer<typeof suiviSchema>;

async function readTracker(url: string, since: number): Promise<TrackerData | null> {
  const code = url.split("#c=")[1];
  const res = await fetch(API, {
    method: "POST",
    headers: { apikey: API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ code, depuis: Math.floor(since) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`suivi GPS : HTTP ${res.status}`);
  const parsed = suiviSchema.safeParse(await res.json());
  return parsed.success ? parsed.data : null; // lien coupé ou expiré
}

export interface Passage {
  km: number;
  at: number; // secondes
  lat: number;
  lon: number;
}

// Suit les positions le long du tracé à partir du dernier km connu, jamais loin devant ni en
// arrière : sur une boucle ou un aller-retour, la même route porte deux kilomètres différents.
export function followRoute(route: RoutePoint[], positions: TrackerData["points"], fromKm: number | null, fromAt: number): Passage[] {
  const out: Passage[] = [];
  let km = fromKm;
  let at = fromAt;
  let lost = 0;
  const window = (lo: number, hi: number) => {
    let a = route.findIndex((p) => p.distKm >= lo);
    a = Math.max(0, a - 1);
    let b = route.findIndex((p) => p.distKm >= hi);
    if (b < 0) b = route.length - 1;
    return [a, Math.max(b, a + 1)] as const;
  };
  for (const [t, lat, lon] of positions) {
    const pos = { lat, lon };
    let hit: { km: number; segIndex: number } | null = null;
    if (km === null) {
      hit = projectFirstPassage(route, pos, 0, ON_ROUTE_M);
    } else {
      const [a, b] = window(km - 0.5, km + Math.max(2, ((t - at) / 3600) * 50 + 1));
      const near = projectOntoRoute(route, pos, a, b);
      if (near.distanceM <= ON_ROUTE_M) hit = near;
      // Raccourci ou longue coupure : repris plus loin, après plusieurs positions hors du tracé.
      else if (++lost >= 3) hit = projectFirstPassage(route, pos, b, ON_ROUTE_M / 2);
    }
    if (!hit) continue;
    lost = 0;
    km = Math.max(km ?? 0, hit.km);
    at = t;
    out.push({ km, at: t, lat, lon });
  }
  return out;
}

// Kilomètres annoncés entre les contrôles : tous les 100 km à partir de 250 km, tous les 50 km
// sur un 200, la mi-parcours seulement en dessous de 150 km. Rien à moins de 15 km d'un
// contrôle, du départ ou de l'arrivée, qui ont déjà leur message.
export function milestones(totalKm: number, controlKms: number[]): number[] {
  const step = totalKm >= 250 ? 100 : totalKm >= 150 ? 50 : 0;
  const all = step ? Array.from({ length: Math.floor(totalKm / step) }, (_, i) => (i + 1) * step) : totalKm >= 60 ? [Math.round(totalKm / 2)] : [];
  return all.filter((m) => [0, totalKm, ...controlKms].every((k) => Math.abs(k - m) >= 15));
}

// De 22 h à 7 h, un kilomètre franchi s'affiche sans faire sonner les téléphones.
const isNight = (s: number) => {
  const h = Number(new Date(s * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", timeZone: "Europe/Paris" }));
  return h >= 22 || h < 7;
};

const running = new Set<string>();
const time = (s: number) => new Date(s * 1000).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });

// Passage périodique (toutes les 2 min) ; renvoie le nombre de pointages et messages publiés.
export async function checkTrackers(now = new Date()): Promise<number> {
  const rows = await prisma.roadbook.findMany({
    where: { liveTrackUrl: { contains: "lameteoducyclo.fr/suivi.html#c=" }, startAt: { not: null } },
    include: { user: { select: { prenom: true } }, checkins: { orderBy: { at: "desc" }, take: 1 } },
  });
  let count = 0;
  for (const r of rows) {
    if (!r.startAt || !r.liveTrackUrl || !isTrackerUrl(r.liveTrackUrl) || running.has(r.id)) continue;
    const start = r.startAt.getTime() / 1000;
    const nowS = now.getTime() / 1000;
    const last = r.checkins[0] ?? null;
    if (nowS < start - BEFORE_START_S || nowS > start + r.limitMinutes * 60 + 7200) continue;
    if (last && (last.status === "arrive" || last.status === "abandon")) continue;
    running.add(r.id);
    try {
      count += await followOne(r, last, start, nowS);
    } catch (err) {
      console.error(`[tracker] ${r.title} :`, err instanceof Error ? err.message : err);
    } finally {
      running.delete(r.id);
    }
  }
  return count;
}

type Row = Awaited<ReturnType<typeof prisma.roadbook.findUniqueOrThrow>> & { user: { prenom: string } };
type Last = { id: string; km: number; at: Date; status: string } | null;

async function followOne(r: Row, last: Last, start: number, nowS: number): Promise<number> {
  const lastAt = last && last.at.getTime() / 1000 >= start - BEFORE_START_S ? last.at.getTime() / 1000 : null;
  const since = lastAt ?? start - BEFORE_START_S;
  const data = await readTracker(r.liveTrackUrl!, since);
  if (!data) return 0;

  const route = decodeRoadbookPoints(r.points);
  const total = route[route.length - 1].distKm;
  const controls = (JSON.parse(r.controls) as { name: string; km: number }[]).filter((c) => c.km > 0.5 && c.km < total - 0.5).sort((a, b) => a.km - b.km);
  const fromKm = lastAt !== null ? last!.km : null;
  const path = followRoute(route, data.points.filter((p) => p[0] > since && p[0] <= nowS + 60), fromKm, since);
  let count = 0;

  type Event = { km: number; at: number; lat: number | null; lon: number | null; source: "gps" | "controle"; status?: "route" | "pause" | "arrive"; message?: string; id: string };
  const events: Event[] = [];
  if (fromKm === null && path.length && path[0].km < 5) events.push({ ...path[0], source: "gps", message: "C'est parti !", id: "t1000e:depart" });

  // Contrôles et kilomètres ronds franchis entre deux positions : heure interpolée.
  const marks = milestones(total, controls.map((c) => c.km));
  let prevKm = fromKm ?? path[0]?.km ?? 0;
  let prevAt = fromKm === null ? (path[0]?.at ?? since) : since;
  for (const p of path) {
    for (const c of controls) {
      if (c.km <= prevKm + 0.01 || p.km < c.km - CONTROL_RADIUS_KM || events.some((e) => e.id === `t1000e:cp:${Math.round(c.km * 10)}`)) continue;
      const part = Math.max(0, Math.min(1, (c.km - prevKm) / Math.max(0.01, p.km - prevKm)));
      events.push({ km: c.km, at: Math.round(prevAt + part * (p.at - prevAt)), lat: p.lat, lon: p.lon, source: "controle", id: `t1000e:cp:${Math.round(c.km * 10)}` });
    }
    for (const m of marks) {
      if (m <= prevKm || m > p.km) continue;
      const at = Math.round(prevAt + ((m - prevKm) / Math.max(0.01, p.km - prevKm)) * (p.at - prevAt));
      events.push({ km: m, at, lat: p.lat, lon: p.lon, source: "gps", message: marks.length === 1 && total < 150 ? "Mi-parcours !" : `${m} km parcourus !`, id: `t1000e:km:${m}` });
    }
    prevKm = Math.max(prevKm, p.km);
    prevAt = p.at;
  }
  const here = path[path.length - 1] ?? null;
  const arrived = here !== null && here.km >= total - 0.4;
  if (arrived) events.push({ ...here, km: total, source: "controle", status: "arrive", id: "t1000e:arrivee" });

  // Repos à l'étape prévue : annoncé une fois, et pas d'alerte de silence tant qu'il dure.
  const stay = data.etapes[data.etapes.length - 1];
  const resting = stay && stay[2] === null && nowS < (stay[3] !== null ? stay[3] + 3600 : stay[1] + 12 * 3600);
  const km = here?.km ?? fromKm;
  if (resting && !arrived && km !== null) {
    events.push({
      km, at: Math.max(stay[1], events[events.length - 1]?.at ?? 0, here?.at ?? 0, since + 1), lat: here?.lat ?? null, lon: here?.lon ?? null, source: "gps", status: "pause",
      message: `À l'étape prévue depuis ${time(stay[1])}${stay[3] !== null ? `, reprise vers ${time(stay[3])}` : ""}`, id: `t1000e:etape:${stay[1]}`,
    });
  } else if (!events.length && here && here.at - since >= REGULAR_MS / 1000) {
    events.push({ ...here, source: "gps", id: `t1000e:${here.at}` });
  }

  // Seul le dernier événement est publié : après une coupure, pas une rafale de vieux pointages.
  // Un contrôle, une étape ou l'arrivée passent avant un kilomètre rond.
  events.sort((a, b) => a.at - b.at);
  const isMark = (e: Event) => e.id.startsWith("t1000e:km:");
  const main = events.map((e) => !isMark(e)).lastIndexOf(true);
  const publishIndex = main >= 0 ? main : events.length - 1;
  const regular = events.length === 1 && /^t1000e:\d+$/.test(events[0].id);
  for (const [i, { id, at, ...e }] of events.entries()) {
    const publish = !regular && i === publishIndex;
    const { duplicate, announced } = await recordCheckin(r.id, { ...e, km: Math.round(e.km * 100) / 100, at: new Date(at * 1000), clientId: id, announce: publish, silent: id.startsWith("t1000e:km:") && isNight(nowS) });
    if (!duplicate && publish && (await announced).publication.status === "published") count++;
  }
  if (resting) {
    const latest = await prisma.roadbookCheckin.findFirst({ where: { roadbookId: r.id }, orderBy: { at: "desc" }, select: { id: true } });
    if (latest) await markAlertSent(r.id, [`silence:${latest.id}`]);
  }

  return count + (await publishMessages(r, data.messages, start));
}

// Messages écrits par le cycliste sur la page de suivi : recopiés une fois sur le canal.
async function publishMessages(r: Row, messages: TrackerData["messages"], start: number): Promise<number> {
  const chatId = config.telegramTrackingChatId;
  if (!r.telegramAnnounce || !chatId) return 0;
  const meta = roadbookMeta(r);
  let count = 0;
  for (const [at, text] of [...messages].sort((a, b) => a[0] - b[0])) {
    const key = `msg:${at}`;
    if (at < start - BEFORE_START_S || !(await isAlertDue(r.id, key, Infinity))) continue;
    const help = /besoin d.aide/i.test(text);
    const links = linksLine(meta);
    const html = [`${help ? "🆘" : "💬"} <b>${escapeHtml(meta.author)}</b> · ${escapeHtml(meta.title)}`, "", `« ${escapeHtml(text)} »`, `Écrit à ${time(at)}`, ...(links ? ["", links] : [])].join("\n");
    if ((await sendTelegram(chatId, html, { linkPreview: false })).ok) {
      await markAlertSent(r.id, [key]);
      count++;
    }
  }
  return count;
}
