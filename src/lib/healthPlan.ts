// Règles de l'objectif de poids et du sommeil : transparentes, sans IA externe.

const DAY = 86_400_000;
export const MIN_BMI = 20; // plancher prudent : aucune cible en dessous
export const MAX_WEEKLY_KG = 0.5;
export const SHORT_NIGHT = 390; // 6 h 30
export const TAPER_FROM = "2027-08-01"; // à l'approche de PBP, on stabilise

export type DayType = "repos" | "recup" | "courte" | "longue" | "brevet";
export interface PlanDay {
  date: string; // AAAA-MM-JJ
  type: DayType;
  why: string | null;
}

const isoAdd = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// Les 7 prochains jours : d'abord les brevets du calendrier, sinon l'habitude de la
// personne (même jour roulé au moins 3 semaines sur les 6 dernières, durée médiane).
export function planDays(today: string, brevets: { date: string; distance: number }[], rides: { startLocal: Date; movingSec: number }[]): PlanDay[] {
  const brevet = new Map<string, number>();
  const after = new Set<string>();
  for (const b of brevets) {
    const length = b.distance >= 600 ? 2 : 1;
    for (let i = 0; i < length; i++) brevet.set(isoAdd(b.date, i), b.distance);
    after.add(isoAdd(b.date, length));
  }
  const perDay = new Map<string, number>();
  for (const r of rides) {
    const d = r.startLocal.toISOString().slice(0, 10);
    perDay.set(d, (perDay.get(d) ?? 0) + r.movingSec);
  }
  return Array.from({ length: 7 }, (_, i): PlanDay => {
    const date = isoAdd(today, i);
    const km = brevet.get(date);
    if (km) return { date, type: "brevet", why: `BRM ${km} km au calendrier` };
    if (after.has(date)) return { date, type: "recup", why: "Lendemain de brevet" };
    const past = Array.from({ length: 6 }, (_, w) => perDay.get(isoAdd(date, -7 * (w + 1))) ?? 0).filter((s) => s >= 20 * 60);
    if (past.length < 3) return { date, type: "repos", why: null };
    const median = past.sort((a, b) => a - b)[Math.floor(past.length / 2)];
    return { date, type: median >= 5 * 3600 ? "brevet" : median >= 2 * 3600 ? "longue" : "courte", why: "D'après tes sorties habituelles" };
  });
}

// Le conseil du jour : un seul message, le plus important d'abord.
export function dailyAdvice(type: DayType, sleepAvg: number | null, tsb: number | null): { level: "ok" | "attention" | "info"; title: string; text: string } {
  const short = sleepAvg !== null && sleepAvg < SHORT_NIGHT;
  const tired = tsb !== null && tsb <= -20;
  if (type === "brevet") {
    return short
      ? { level: "attention", title: "Brevet après des nuits courtes", text: "Pars tranquillement, mange dès la première heure et arrête-toi si tu as sommeil : la somnolence est un vrai danger sur la route." }
      : { level: "ok", title: "Jour de brevet", text: "Pars tranquillement et mange dès la première heure. Ce n'est pas un jour pour se restreindre." };
  }
  if (type === "recup") return { level: "info", title: "Récupération", text: "Mange à ta faim, avec des protéines et des féculents, hydrate-toi et couche-toi tôt." };
  if (short && tired) return { level: "attention", title: "Lève le pied", text: "Nuits courtes et fatigue d'entraînement élevée : repos ou sortie très facile aujourd'hui." };
  if (short) return { level: "attention", title: "Nuits courtes", text: type === "repos" ? "Profite du jour de repos pour avancer ton coucher." : "Garde la sortie, mais reste en endurance et avance ton coucher." };
  if (tired) return { level: "attention", title: "Fatigue d'entraînement élevée", text: "Reste facile aujourd'hui et ne réduis pas les féculents." };
  if (type === "longue") return { level: "ok", title: "Sortie longue", text: "Bon petit-déjeuner, et de quoi manger dès la deuxième heure." };
  if (type === "courte") return { level: "ok", title: "Sortie courte", text: "Tu peux suivre ton programme normalement." };
  return { level: "ok", title: "Jour de repos", text: "Bon jour pour soigner les légumes, les protéines et le sommeil." };
}

export interface Goal {
  targetKg: number;
  startKg: number;
  startAt: Date;
  weeklyKg: number;
}

export function goalProblem(targetKg: number, currentKg: number, heightCm: number, weeklyKg = 0): "above_current" | "too_low" | "rate_too_high" | null {
  if (targetKg > currentKg) return "above_current";
  if (targetKg < MIN_BMI * (heightCm / 100) ** 2) return "too_low";
  if (weeklyKg > currentKg * 0.006) return "rate_too_high"; // 0,6 % du poids par semaine
  return null;
}

export function goalStatus(goal: Goal, weekKg: number | null, now = Date.now()) {
  const weeks = Math.max(0, (now - goal.startAt.getTime()) / (7 * DAY));
  const plannedKg = Math.max(goal.targetKg, goal.startKg - goal.weeklyKg * weeks);
  const reachedOn = new Date(goal.startAt.getTime() + ((goal.startKg - goal.targetKg) / goal.weeklyKg) * 7 * DAY).toISOString().slice(0, 10);
  const taper = new Date(now).toISOString().slice(0, 10) >= TAPER_FROM;
  let pace: "unknown" | "reached" | "too_fast" | "on_track" | "behind" = "unknown";
  if (weekKg !== null) {
    if (weekKg < plannedKg - 1) pace = "too_fast";
    else if (weekKg <= goal.targetKg + 0.3) pace = "reached";
    else pace = weekKg <= plannedKg + 0.5 ? "on_track" : "behind";
  }
  return { plannedKg: Math.round(plannedKg * 10) / 10, reachedOn, taper, pace, lateForPbp: reachedOn >= TAPER_FROM };
}

// Une ligne par échantillon Santé : « début;fin;valeur » (dates ISO 8601).
// On ignore « au lit » et « éveil », et on fusionne les chevauchements entre sources.
export function parseSleep(samples: string): { date: string; asleep: number } | null {
  const spans: { from: number; to: number; date: string }[] = [];
  for (const line of samples.split(/\r?\n/)) {
    const [start, end, value = ""] = line.split(";").map((x) => x.trim());
    if (!start || !end || /awake|bed|éveil|réveil|lit/i.test(value)) continue;
    const from = Date.parse(start);
    const to = Date.parse(end);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 16 * 3_600_000) continue;
    spans.push({ from, to, date: end.slice(0, 10) });
  }
  if (!spans.length) return null;
  spans.sort((a, b) => a.from - b.from);
  const last = spans.reduce((a, b) => (b.to > a.to ? b : a));
  let total = 0;
  let covered = 0;
  for (const s of spans) {
    if (s.to < last.to - 20 * 3_600_000) continue; // nuit précédente
    total += Math.max(0, s.to - Math.max(s.from, covered));
    covered = Math.max(covered, s.to);
  }
  return { date: last.date, asleep: Math.round(total / 60_000) };
}

export function sleepReport(nights: { date: string; asleep: number }[], now = Date.now()) {
  const since = (days: number) => new Date(now - days * DAY).toISOString().slice(0, 10);
  const avg = (l: { asleep: number }[]) => (l.length ? Math.round(l.reduce((s, n) => s + n.asleep, 0) / l.length) : null);
  const recent = nights.filter((n) => n.date > since(3));
  const week = nights.filter((n) => n.date > since(7));
  const recentAvg = recent.length >= 2 ? avg(recent) : null;
  const weekAvg = week.length >= 3 ? avg(week) : null;
  const spread = week.length >= 3 && weekAvg !== null ? Math.round(Math.sqrt(week.reduce((s, n) => s + (n.asleep - weekAvg) ** 2, 0) / week.length)) : null;
  let advice = "Envoie au moins 2 nuits récentes pour obtenir un conseil.";
  if (recentAvg !== null) {
    if (recentAvg < SHORT_NIGHT) advice = "Plusieurs nuits courtes : allège la prochaine séance et avance ton coucher.";
    else if (spread !== null && spread > 75) advice = "Durées très variables : vise des heures de coucher et de lever régulières.";
    else advice = "Sommeil correct : tu peux suivre ton programme.";
  }
  return { recentAvg, weekAvg, spread, advice };
}
