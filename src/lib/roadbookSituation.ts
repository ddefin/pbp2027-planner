import { prisma } from "../db.js";
import { config } from "../config.js";
import { isTrackerUrl } from "../shared/trackerUrl.js";
import { bearingDeg, fromCompactPoint, pointAtKm, routeBearingAt, type CompactPoint, type RoutePoint } from "./geo.js";
import { fetchCurrentAt, fetchForecastAt, pickForecastSlot, reverseGeocode, type PointForecastSlot } from "./openWeather.js";
import { alertsFor, windAlongRoute, type WeatherAlert, type WindRelation } from "./routeWeather.js";
import { escapeHtml, sendTelegramLong } from "./telegram.js";
import { isAlertDue, markAlertSent } from "./alertState.js";
import {
  buildSchedule,
  computeLiveStatus,
  formatMinutes,
  gainBetween,
  plannedMinuteAt,
  type LiveStatus,
  type PacingSettings,
  type RoadbookControl,
  type ScheduleRow,
  type CheckinStatus,
  CHECKIN_STATUS_LABEL,
} from "../shared/roadbookCalc.js";

// Évite qu'un double appui (ou un pointage web + Telegram simultanés) publie deux
// messages quasi identiques sur le canal.
const ANNOUNCE_COOLDOWN_MS = 2 * 60_000;
const MAX_CHECKINS_KEPT = 500;

export interface WeatherPoint {
  label: string;
  km: number;
  at: Date;
  slot: PointForecastSlot;
  relation: WindRelation | null;
  alongKmh: number | null;
  alerts: WeatherAlert[];
}

// Un pointage plus ancien que ça à l'arrivée est considéré « différé » (envoyé après coup,
// typiquement parce que le réseau était coupé) : la météo « maintenant » n'aurait aucun
// sens pour une position vieille de plusieurs heures.
const DELAYED_AFTER_MS = 20 * 60_000;

export interface Situation {
  delayed: boolean;
  km: number;
  totalKm: number;
  kmLeft: number;
  at: Date;
  startAt: Date | null;
  elapsedMin: number | null;
  avgAllKmh: number | null; // pauses comprises
  avgMovingKmh: number | null; // hors pauses (pauses PRÉVUES aux contrôles passés déduites)
  status: LiveStatus | null;
  lastControl: ScheduleRow | null;
  nextControl: ScheduleRow | null;
  nextControlEta: Date | null;
  plannedFinishAt: Date | null; // à l'allure prévue, montées et pauses restantes comprises
  paceFinishAt: Date | null; // au rythme moyen réel depuis le départ
  limitAt: Date | null;
  remainingGainM: number | null;
  place: string | null;
  weather: WeatherPoint[];
  // Déclaré par le randonneur au pointage (absent pour un résumé calculé sans pointage).
  riderStatus?: CheckinStatus;
  note?: string | null;
}

export interface RoadbookForSituation {
  classKm: number;
  limitMinutes: number;
  movingSpeedKmh: number;
  climbPenaltyMinPer100m: number;
  startAt: Date | null;
  controls: RoadbookControl[];
  points: RoutePoint[];
}

const addMin = (d: Date, min: number) => new Date(d.getTime() + min * 60_000);

// Partie déterministe (sans réseau) : tout ce qui se déduit du roadbook, du km pointé
// et de l'heure. Testée telle quelle ; la ville et la météo sont ajoutées ensuite.
export function computeSituation(rb: RoadbookForSituation, km: number, at: Date, now = new Date()): Omit<Situation, "place" | "weather"> {
  const settings: PacingSettings = {
    movingSpeedKmh: rb.movingSpeedKmh,
    climbPenaltyMinPer100m: rb.climbPenaltyMinPer100m,
    classKm: rb.classKm,
    limitMinutes: rb.limitMinutes,
  };
  const totalKm = rb.points[rb.points.length - 1].distKm;
  const schedule = buildSchedule(rb.controls, rb.points, settings);
  const kmLeft = Math.max(0, totalKm - km);
  const elapsedMin = rb.startAt ? (at.getTime() - rb.startAt.getTime()) / 60_000 : null;
  const valid = elapsedMin !== null && elapsedMin > 0;

  const lastControl = [...schedule].reverse().find((r) => r.km <= km + 0.05) ?? null;
  const nextControl = schedule.find((r) => r.km > km + 0.05) ?? null;
  const plannedFromHere = (targetKm: number) => plannedMinuteAt(schedule, targetKm) - plannedMinuteAt(schedule, km);

  const stopsTaken = schedule.filter((r) => r.index > 0 && r.km < km - 0.05).reduce((s, r) => s + r.stopMinutes, 0);
  const movingMin = valid ? elapsedMin - stopsTaken : null;
  const avgAllKmh = valid && km > 0 ? (km / elapsedMin) * 60 : null;

  return {
    delayed: now.getTime() - at.getTime() > DELAYED_AFTER_MS,
    km,
    totalKm,
    kmLeft,
    at,
    startAt: rb.startAt,
    elapsedMin: valid ? elapsedMin : null,
    avgAllKmh,
    avgMovingKmh: movingMin !== null && movingMin > 0 && km > 0 ? (km / movingMin) * 60 : null,
    status: valid ? computeLiveStatus({ schedule, km, elapsedMin, settings, totalKm }) : null,
    lastControl,
    nextControl,
    nextControlEta: nextControl ? addMin(at, plannedFromHere(nextControl.km)) : null,
    plannedFinishAt: kmLeft > 0 ? addMin(at, plannedFromHere(totalKm)) : at,
    paceFinishAt: avgAllKmh && kmLeft > 0 ? addMin(at, (kmLeft / avgAllKmh) * 60) : null,
    limitAt: rb.startAt ? addMin(rb.startAt, rb.limitMinutes) : null,
    remainingGainM: kmLeft > 0 ? gainBetween(rb.points, km, totalKm) : 0,
  };
}

async function weatherAt(points: RoutePoint[], label: string, km: number, at: Date, current = false, bearing?: number): Promise<WeatherPoint | null> {
  const p = pointAtKm(points, km);
  // "Maintenant" : observation réelle ; ensuite : prévision au créneau de l'heure estimée.
  const slot = current ? await fetchCurrentAt(p.lat, p.lon) : pickForecastSlot((await fetchForecastAt(p.lat, p.lon))?.slots ?? [], at);
  if (!slot) return null;
  const wind = slot.windFromDeg !== null ? windAlongRoute(slot.windFromDeg, slot.windSpeedKmh, bearing ?? routeBearingAt(points, km)) : null;
  return { label, km, at, slot, relation: wind?.relation ?? null, alongKmh: wind?.alongKmh ?? null, alerts: alertsFor(slot, wind?.alongKmh ?? null) };
}

// Ville + météo maintenant, au prochain contrôle et à l'arrivée (aux heures estimées).
export async function gatherSituation(rb: RoadbookForSituation, km: number, at: Date, position: { lat: number; lon: number } | null, now = new Date()): Promise<Situation> {
  const base = computeSituation(rb, km, at, now);
  const here = position ?? pointAtKm(rb.points, km);

  // Pointage différé : pas de météo « maintenant » (elle serait celle d'un autre endroit
  // et d'une autre heure) ; les prévisions à venir restent calculées.
  const targets: { label: string; km: number; at: Date }[] = base.delayed ? [] : [{ label: "Maintenant", km, at }];
  if (base.nextControl && base.nextControlEta && base.nextControl.km < base.totalKm - 0.5) {
    targets.push({ label: base.nextControl.name, km: base.nextControl.km, at: base.nextControlEta });
  }
  if (base.kmLeft > 0 && base.plannedFinishAt) targets.push({ label: "Arrivée", km: base.totalKm, at: base.plannedFinishAt });

  const [place, ...weather] = await Promise.all([
    reverseGeocode(here.lat, here.lon),
    ...targets.map((t) => weatherAt(rb.points, t.label, t.km, t.at, t.label === "Maintenant")),
  ]);
  return { ...base, place, weather: weather.filter((w): w is WeatherPoint => w !== null) };
}

// Cap moyen du tronçon en cours (dernier pointage → prochain contrôle) : c'est lui qui dit
// si le vent sera de dos ou de face sur les prochaines heures, pas le cap d'un virage local.
export function sectionBearing(points: RoutePoint[], fromKm: number, toKm: number | null): number {
  const total = points[points.length - 1].distKm;
  const end = Math.min(total, toKm !== null && toKm > fromKm + 1 ? toKm : fromKm + 20);
  if (end - fromKm < 0.5) return routeBearingAt(points, fromKm);
  return bearingDeg(pointAtKm(points, fromKm), pointAtKm(points, end));
}

// Météo pour les proches : maintenant au dernier pointage, puis à +2 h et +3 h à l'endroit
// où il devrait être à son rythme constaté (pas d'avancée en pause, à l'arrivée ou à l'abandon).
export async function liveOutlook(
  points: RoutePoint[],
  p: { km: number; at: Date; avgKmh: number | null; nextControlKm: number | null; moving: boolean; now: Date },
): Promise<{ bearing: number; items: (WeatherPoint & { hoursAhead: number })[] }> {
  const total = points[points.length - 1].distKm;
  const bearing = sectionBearing(points, p.km, p.nextControlKm);
  const kmAt = (t: Date) => {
    if (!p.moving || !p.avgKmh) return p.km;
    const h = Math.max(0, (t.getTime() - p.at.getTime()) / 3_600_000);
    return Math.min(total, p.km + p.avgKmh * h);
  };
  const plan = [0, 2, 3].map((h) => ({ h, at: new Date(p.now.getTime() + h * 3_600_000) }));
  const items = await Promise.all(
    plan.map(async ({ h, at }) => {
      const km = h === 0 ? p.km : kmAt(at);
      const w = await weatherAt(points, h === 0 ? "Maintenant" : `Dans ${h} h`, km, at, h === 0, bearing);
      return w ? { ...w, hoursAhead: h } : null;
    }),
  );
  return { bearing, items: items.filter((w): w is WeatherPoint & { hoursAhead: number } => w !== null) };
}

const time = (d: Date) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
const dayTime = (d: Date, ref: Date) => {
  const sameDay = d.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }) === ref.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
  return sameDay ? time(d) : `${d.toLocaleDateString("fr-FR", { weekday: "short", timeZone: "Europe/Paris" })} ${time(d)}`;
};
const kmFmt = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
const signed = (min: number) => (min >= 0 ? `+${formatMinutes(min)}` : formatMinutes(min));
const LEVEL_DOT = { ok: "🟢", tight: "🟠", late: "🔴" } as const;
const STATUS_EMOJI: Record<CheckinStatus, string> = { route: "🚴", pause: "⏸️", arrive: "🏁", abandon: "🛑" };
const RELATION_TXT: Record<WindRelation, string> = { face: "de face", dos: "de dos", travers: "de travers" };
const ALERT_TXT: Record<WeatherAlert, string> = { vent_fort: "vent fort", vent_de_face: "vent de face", pluie: "pluie", froid: "froid", chaleur: "chaleur" };

function weatherEmoji(icon: string): string {
  const c = icon.slice(0, 2);
  return ({ "01": "☀️", "02": "🌤️", "03": "☁️", "04": "☁️", "09": "🌧️", "10": "🌦️", "11": "⛈️", "13": "❄️", "50": "🌫️" } as Record<string, string>)[c] ?? "🌡️";
}

// Barre d'avancement en 10 cases : lisible d'un coup d'œil dans le canal, quel que soit
// l'appareil (pas d'alignement en colonnes, qui casse avec les polices proportionnelles).
function progressBar(km: number, total: number): string {
  const ratio = total > 0 ? Math.max(0, Math.min(1, km / total)) : 0;
  const filled = Math.round(ratio * 10);
  return `${"▰".repeat(filled)}${"▱".repeat(10 - filled)} ${Math.round(ratio * 100)} %`;
}

function weatherBlock(w: WeatherPoint, ref: Date): string {
  const s = w.slot;
  const head = w.label === "Maintenant" ? "Maintenant" : `${escapeHtml(w.label)} · vers ${dayTime(w.at, ref)}`;
  const wind = `💨 ${s.windSpeedKmh}${s.windGustsKmh ? `–${s.windGustsKmh}` : ""} km/h${w.relation ? ` ${RELATION_TXT[w.relation]}` : ""}`;
  const rain = `💧 ${Math.round(s.precipitationProbability * 100)} %${s.rainMm > 0 ? ` (${kmFmt(s.rainMm)} mm)` : ""}`;
  return `<b>${head}</b> — ${weatherEmoji(s.icon)} ${s.tempC}° (ressenti ${s.feelsLikeC}°), ${escapeHtml(s.description)}\n      ${wind} · ${rain}`;
}

// Message HTML Telegram, en blocs titrés : l'essentiel (où, combien, dans les temps ?)
// en tête, le détail ensuite. Chaque bloc ou ligne disparaît quand l'info manque (pas
// d'heure de départ, pas de météo configurée...) plutôt que d'afficher des "?".
export interface SituationMeta {
  author: string;
  title: string;
  classKm: number;
  limitMinutes: number;
  liveTrackUrl: string | null;
  beaconUrl?: string | null;
  shareUrl: string | null;
}

export function linksLine(meta: Pick<SituationMeta, "liveTrackUrl" | "beaconUrl" | "shareUrl">): string | null {
  const links: string[] = [];
  if (meta.liveTrackUrl) links.push(`<a href="${escapeHtml(meta.liveTrackUrl)}">📡 ${isTrackerUrl(meta.liveTrackUrl) ? "Suivi en direct" : "Garmin LiveTrack"}</a>`);
  if (meta.beaconUrl) links.push(`<a href="${escapeHtml(meta.beaconUrl)}">📡 Strava Beacon</a>`);
  if (meta.shareUrl) links.push(`<a href="${escapeHtml(meta.shareUrl)}">🗺️ Roadbook et suivi</a>`);
  return links.length ? links.join("  ·  ") : null;
}

export function formatSituationMessage(s: Situation, meta: SituationMeta): string {
  const blocks: string[][] = [];
  const st = s.status;
  const finished = s.kmLeft === 0 || s.riderStatus === "arrive";
  const abandoned = s.riderStatus === "abandon";

  // En-tête : qui, quel brevet, où, quand.
  const head = [`🚴 <b>${escapeHtml(meta.author)}</b> · ${escapeHtml(meta.title)}`];
  head.push(`📍 ${s.place ? `Près de <b>${escapeHtml(s.place)}</b> — ` : ""}pointage à ${time(s.at)}`);
  if (s.delayed) head.push("⏳ <i>Pointage envoyé avec retard (réseau indisponible) : la position date de l'heure indiquée.</i>");
  const rider = s.riderStatus ?? "route";
  if (rider !== "route") head.push(`${STATUS_EMOJI[rider]} <b>${CHECKIN_STATUS_LABEL[rider]}</b>`);
  if (s.note) head.push(`💬 « ${escapeHtml(s.note)} »`);
  blocks.push(head);

  // Progression.
  const prog = ["<b>📏 PROGRESSION</b>", progressBar(s.km, s.totalKm), `Parcourus : <b>${kmFmt(s.km)} km</b> / ${kmFmt(s.totalKm)} km`];
  if (!finished) prog.push(`Restants : <b>${kmFmt(s.kmLeft)} km</b>${s.remainingGainM ? ` · D+ restant ${s.remainingGainM} m` : ""}`);
  if (s.elapsedMin !== null) prog.push(`En route depuis : ${formatMinutes(s.elapsedMin)}`);
  blocks.push(prog);

  if (abandoned) {
    // Abandon : ni délais ni arrivée estimée, seulement où il s'est arrêté et les liens.
    const links = linksLine(meta);
    if (links) blocks.push([links]);
    return blocks.map((b) => b.join("\n")).join("\n\n");
  }

  if (finished) {
    const inTime = s.limitAt ? s.at <= s.limitAt : null;
    blocks.push([
      `🏁 <b>ARRIVÉ${s.elapsedMin !== null ? ` EN ${formatMinutes(s.elapsedMin)}` : ""}</b>`,
      inTime === null ? "" : inTime ? `✅ Dans les délais du BRM ${meta.classKm} (${formatMinutes(meta.limitMinutes)})` : `❌ Hors délai du BRM ${meta.classKm} (${formatMinutes(meta.limitMinutes)})`,
    ].filter(Boolean));
  } else if (!s.startAt) {
    blocks.push(["⏱ Heure de départ non renseignée dans le roadbook : pas de calcul d'avance/retard."]);
  } else if (s.elapsedMin === null) {
    // Pointage AVANT l'heure de départ du roadbook (essai, ou date du brevet mal saisie).
    const when = s.startAt.toLocaleString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
    blocks.push([`⏱ Départ prévu le ${when} : pointage avant le départ, pas de calcul d'avance/retard.`]);
  } else if (st) {
    // Délais : la barrière officielle d'abord (c'est l'élimination), puis le plan perso.
    const delays = [`<b>⏱ DÉLAIS · BRM ${meta.classKm} en ${formatMinutes(meta.limitMinutes)}</b>`];
    if (st.nextControl) {
      const closeAt = s.startAt ? addMin(s.startAt, st.nextControl.closeMin) : null;
      const word = st.closedAlready ? "HORS DÉLAI" : st.barrierLevel === "ok" ? "dans les temps" : st.barrierLevel === "tight" ? "tangent" : "en retard";
      delays.push(
        `${LEVEL_DOT[st.closedAlready ? "late" : st.barrierLevel]} Barrière horaire : <b>${st.barrierMarginMin !== null ? signed(st.barrierMarginMin) : "—"}</b> · ${word}`,
      );
      delays.push(`      ${escapeHtml(st.nextControl.name)} (km ${Math.round(st.nextControl.km)})${closeAt ? ` ferme à ${dayTime(closeAt, s.at)}` : ""}`);
    }
    delays.push(`${LEVEL_DOT[st.planLevel]} Objectif perso : <b>${signed(st.planDeltaMin)}</b> ${st.planDeltaMin >= 0 ? "d'avance" : "de retard"}`);
    blocks.push(delays);
  }

  // Allure.
  if (s.avgAllKmh || (st?.requiredSpeedFinishKmh && !finished)) {
    const pace = ["<b>🚀 ALLURE</b>"];
    if (s.avgAllKmh) pace.push(`Moyenne pauses comprises : <b>${kmFmt(s.avgAllKmh)} km/h</b>`);
    if (s.avgMovingKmh) pace.push(`Moyenne hors pauses : ≈ ${kmFmt(s.avgMovingKmh)} km/h`);
    if (st?.requiredSpeedFinishKmh && !finished) pace.push(`Minimum pour finir dans les délais : ${kmFmt(st.requiredSpeedFinishKmh)} km/h`);
    blocks.push(pace);
  }

  // Arrivée estimée.
  if (!finished && s.plannedFinishAt) {
    const margin = s.limitAt ? Math.round((s.limitAt.getTime() - s.plannedFinishAt.getTime()) / 60_000) : null;
    const arr = ["<b>🏁 ARRIVÉE ESTIMÉE</b>", `<b>${dayTime(s.plannedFinishAt, s.at)}</b> à l'allure prévue (montées et pauses comprises)`];
    if (s.paceFinishAt) arr.push(`${dayTime(s.paceFinishAt, s.at)} au rythme actuel`);
    if (s.limitAt && s.elapsedMin !== null) arr.push(`Délai officiel : ${dayTime(s.limitAt, s.at)}${margin !== null ? ` · marge ${signed(margin)}` : ""}`);
    blocks.push(arr);
  }

  // Prochain contrôle.
  if (!finished && s.nextControl && s.nextControlEta && s.nextControl.km < s.totalKm - 0.5) {
    blocks.push([
      "<b>🔜 PROCHAIN CONTRÔLE</b>",
      `${escapeHtml(s.nextControl.name)} — dans ${kmFmt(s.nextControl.km - s.km)} km, vers ${dayTime(s.nextControlEta, s.at)}`,
    ]);
  }

  // Météo, puis vigilance regroupée (une seule ligne, sans doublons).
  if (s.weather.length) {
    blocks.push(["<b>🌦️ MÉTÉO SUR LE PARCOURS</b>", ...s.weather.map((w) => weatherBlock(w, s.at))]);
    const alerts = [...new Set(s.weather.flatMap((w) => w.alerts))];
    if (alerts.length) blocks.push([`⚠️ <b>Vigilance</b> : ${alerts.map((a) => ALERT_TXT[a]).join(", ")}`]);
  }

  const links = linksLine(meta);
  if (links) blocks.push([links]);

  return blocks.map((b) => b.join("\n")).join("\n\n");
}

export function decodeRoadbookPoints(json: string): RoutePoint[] {
  return (JSON.parse(json) as CompactPoint[]).map(fromCompactPoint);
}

type RoadbookRow = Awaited<ReturnType<typeof prisma.roadbook.findUniqueOrThrow>>;

export function toSituationInput(r: RoadbookRow): RoadbookForSituation {
  return {
    classKm: r.classKm,
    limitMinutes: r.limitMinutes,
    movingSpeedKmh: r.movingSpeedKmh,
    climbPenaltyMinPer100m: r.climbPenaltyMinPer100m,
    startAt: r.startAt,
    controls: JSON.parse(r.controls) as RoadbookControl[],
    points: decodeRoadbookPoints(r.points),
  };
}

export interface SituationContext {
  situation: Situation;
  meta: SituationMeta;
  telegramAnnounce: boolean;
}

type CheckinForSituation = { km: number; lat: number | null; lon: number | null; at: Date; status?: string; message?: string | null };

export async function buildSituation(roadbookId: string, checkin: CheckinForSituation, now = new Date()): Promise<SituationContext | null> {
  const r = await prisma.roadbook.findUnique({ where: { id: roadbookId }, include: { user: { select: { prenom: true } } } });
  if (!r) return null;
  const situation = await gatherSituation(toSituationInput(r), checkin.km, checkin.at, checkin.lat !== null && checkin.lon !== null ? { lat: checkin.lat, lon: checkin.lon } : null, now);
  situation.riderStatus = (checkin.status as CheckinStatus | undefined) ?? "route";
  situation.note = checkin.message ?? null;
  return { situation, meta: roadbookMeta(r), telegramAnnounce: r.telegramAnnounce };
}

export function roadbookMeta(r: RoadbookRow & { user: { prenom: string } }): SituationMeta {
  const shareUrl = r.shareToken && config.publicUrl ? `${config.publicUrl.replace(/\/$/, "")}/r/${r.shareToken}` : null;
  return { author: r.user.prenom, title: r.title, classKm: r.classKm, limitMinutes: r.limitMinutes, liveTrackUrl: r.liveTrackUrl, beaconUrl: r.beaconUrl, shareUrl };
}

export async function buildSituationMessage(roadbookId: string, checkin: CheckinForSituation): Promise<string | null> {
  const ctx = await buildSituation(roadbookId, checkin);
  return ctx ? formatSituationMessage(ctx.situation, ctx.meta) : null;
}

// ─── Alerte « barrière horaire en danger », envoyée à part du résumé ───

export function formatBarrierAlert(s: Situation, meta: SituationMeta): string | null {
  const st = s.status;
  if (!st?.nextControl || s.kmLeft === 0) return null;
  const closeAt = s.startAt ? addMin(s.startAt, st.nextControl.closeMin) : null;
  const L = [`🚨 <b>${escapeHtml(meta.author)}</b> · ${escapeHtml(meta.title)}`, ""];
  L.push(
    st.closedAlready
      ? `<b>Barrière horaire dépassée</b> : ${escapeHtml(st.nextControl.name)} (km ${Math.round(st.nextControl.km)}) est déjà fermé${closeAt ? ` depuis ${dayTime(closeAt, s.at)}` : ""}.`
      : `<b>Barrière horaire en danger</b> : à son allure actuelle, ${escapeHtml(st.nextControl.name)} (km ${Math.round(st.nextControl.km)}) serait atteint avec <b>${st.barrierMarginMin !== null ? signed(st.barrierMarginMin) : "—"}</b> de marge${closeAt ? ` (fermeture ${dayTime(closeAt, s.at)})` : ""}.`,
  );
  if (!st.closedAlready && st.requiredSpeedNextKmh) L.push(`Il faudrait rouler à <b>${kmFmt(st.requiredSpeedNextKmh)} km/h</b> en moyenne pour y arriver à temps (à ${kmFmt(st.nextControl.km - s.km)} km).`);
  L.push(`📍 km ${kmFmt(s.km)} / ${kmFmt(s.totalKm)} · pointage à ${time(s.at)}`);
  const links = linksLine(meta);
  if (links) L.push("", links);
  return L.join("\n");
}

// Au pointage : si la barrière du prochain contrôle est perdue, alerte séparée (une seule
// fois par contrôle). Pas pour un pointage différé : sa position est trop ancienne pour
// dire où en est le randonneur MAINTENANT.
async function maybeSendBarrierAlert(roadbookId: string, ctx: SituationContext): Promise<void> {
  const chatId = config.telegramTrackingChatId;
  const st = ctx.situation.status;
  if (!ctx.telegramAnnounce || !chatId || ctx.situation.delayed || !st?.nextControl) return;
  if (!st.closedAlready && st.barrierLevel !== "late") return;
  const key = `barrier:${Math.round(st.nextControl.km * 10)}`;
  if (!(await isAlertDue(roadbookId, key, Infinity))) return;
  const html = formatBarrierAlert(ctx.situation, ctx.meta);
  if (!html) return;
  const sent = await sendTelegramLong(chatId, html, { linkPreview: false });
  if (sent.ok) await markAlertSent(roadbookId, [key]);
}

// Même résumé, au format WhatsApp : gras en *texte*, liens écrits en clair (WhatsApp
// ne sait pas afficher un lien derrière un libellé), aucune balise HTML. La conversion
// part du message Telegram pour que les deux restent toujours identiques sur le fond.
export function toWhatsAppText(html: string): string {
  return html
    .replace(/<a href="([^"]*)">([^<]*)<\/a>/g, (_m, url: string, label: string) => `${label} : ${url.replace(/&amp;/g, "&")}`)
    .replace(/<b>([\s\S]*?)<\/b>/g, (_m, inner: string) => {
      // WhatsApp n'applique le gras que si l'astérisque touche du texte (pas d'espace).
      const lead = inner.match(/^\s*/)![0];
      const trail = inner.match(/\s*$/)![0];
      const core = inner.trim();
      return core ? `${lead}*${core}*${trail}` : inner;
    })
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

// Résumé à partir du DERNIER pointage d'un roadbook (bouton « Partager sur WhatsApp »).
export async function latestSituationMessage(roadbookId: string): Promise<{ html: string; at: Date } | null> {
  const last = await prisma.roadbookCheckin.findFirst({ where: { roadbookId }, orderBy: { at: "desc" } });
  if (!last) return null;
  const html = await buildSituationMessage(roadbookId, last);
  return html ? { html, at: last.at } : null;
}

export type AnnounceOutcome = {
  message: string | null;
  publication:
    | { status: "published" }
    | { status: "disabled" }
    | { status: "cooldown" }
    | { status: "skipped" } // publication volontairement omise (lot de pointages rattrapés) ou doublon
    | { status: "error"; error: string };
};

export type CheckinInput = {
  km: number;
  lat: number | null;
  lon: number | null;
  source: "gps" | "manuel" | "controle";
  status?: CheckinStatus;
  message?: string | null;
  // Heure réelle du pointage (file hors réseau) ; par défaut, maintenant.
  at?: Date;
  // Identifiant fourni par le téléphone : un renvoi du même pointage ne crée pas de doublon.
  clientId?: string | null;
  // false : enregistre sans publier (pointages rattrapés en lot : seul le dernier publie).
  announce?: boolean;
  // Publié sans sonnerie (kilomètres franchis la nuit).
  silent?: boolean;
};

type StoredCheckin = { id: string; km: number; lat: number | null; lon: number | null; source: string; status: string; message: string | null; at: Date };

// Enregistre un pointage (web ou Telegram), borne l'historique et publie le résumé sur
// le canal si le randonneur l'a accepté. La publication n'est jamais bloquante ni
// fatale : un canal mal configuré ne doit pas empêcher de pointer.
export async function recordCheckin(
  roadbookId: string,
  input: CheckinInput,
): Promise<{ checkin: StoredCheckin; duplicate: boolean; announced: Promise<AnnounceOutcome> }> {
  const { announce = true, silent = false, clientId = null, at, ...data } = input;

  if (clientId) {
    const existing = await prisma.roadbookCheckin.findUnique({ where: { roadbookId_clientId: { roadbookId, clientId } } });
    if (existing) return { checkin: existing, duplicate: true, announced: Promise.resolve({ message: null, publication: { status: "skipped" } }) };
  }

  let checkin: StoredCheckin;
  try {
    checkin = await prisma.roadbookCheckin.create({ data: { roadbookId, ...data, clientId, ...(at ? { at } : {}) } });
  } catch (err) {
    // Deux envois simultanés du même pointage (réseau qui rejoue la requête) : le second
    // heurte la contrainte d'unicité — on renvoie le pointage déjà enregistré.
    const existing = clientId ? await prisma.roadbookCheckin.findUnique({ where: { roadbookId_clientId: { roadbookId, clientId } } }) : null;
    if (existing) return { checkin: existing, duplicate: true, announced: Promise.resolve({ message: null, publication: { status: "skipped" } }) };
    throw err;
  }

  const old = await prisma.roadbookCheckin.findMany({ where: { roadbookId }, orderBy: { at: "desc" }, skip: MAX_CHECKINS_KEPT, select: { id: true } });
  if (old.length) await prisma.roadbookCheckin.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });

  if (!announce) return { checkin, duplicate: false, announced: Promise.resolve({ message: null, publication: { status: "skipped" } }) };

  const announced = (async (): Promise<AnnounceOutcome> => {
    const ctx = await buildSituation(roadbookId, checkin);
    if (!ctx) return { message: null, publication: { status: "error", error: "Résumé indisponible" } };
    const message = formatSituationMessage(ctx.situation, ctx.meta);
    const r = await prisma.roadbook.findUnique({ where: { id: roadbookId }, select: { telegramAnnounce: true, lastAnnouncedAt: true } });
    if (!r?.telegramAnnounce) return { message, publication: { status: "disabled" } };
    const cooledDown = !r.lastAnnouncedAt || Date.now() - r.lastAnnouncedAt.getTime() >= ANNOUNCE_COOLDOWN_MS;
    if (!cooledDown) return { message, publication: { status: "cooldown" } };

    const chatId = config.telegramTrackingChatId;
    const result = chatId
      ? await sendTelegramLong(chatId, message, { linkPreview: false, silent })
      : { ok: false as const, error: "Canal non configuré sur le serveur (TELEGRAM_TRACKING_CHAT_ID absente de .env.production)" };
    await prisma.roadbook.update({
      where: { id: roadbookId },
      data: {
        lastAnnounceAttemptAt: new Date(),
        lastAnnounceError: result.ok ? null : result.error,
        ...(result.ok ? { lastAnnouncedAt: new Date() } : {}),
      },
    });
    // L'alerte de barrière passe même si le résumé a été limité par l'anti-doublon (elle a
    // sa propre mémoire) ; une erreur ici ne doit jamais faire échouer le pointage.
    await maybeSendBarrierAlert(roadbookId, ctx).catch((err) => console.error("[roadbook] alerte barrière impossible :", err));
    return { message, publication: result.ok ? { status: "published" } : { status: "error", error: result.error } };
  })().catch((err): AnnounceOutcome => {
    console.error("[roadbook] résumé de situation impossible :", err);
    return { message: null, publication: { status: "error", error: err instanceof Error ? err.message : "erreur interne" } };
  });

  return { checkin, duplicate: false, announced };
}
