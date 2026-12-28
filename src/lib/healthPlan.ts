// Règles de l'objectif de poids et du sommeil : transparentes, sans IA externe.

const DAY = 86_400_000;
export const MIN_BMI = 20; // plancher prudent : aucune cible en dessous
export const MAX_WEEKLY_KG = 0.5;
export const TAPER_FROM = "2027-08-01"; // à l'approche de PBP, on stabilise

export interface Goal {
  targetKg: number;
  startKg: number;
  startAt: Date;
  weeklyKg: number;
}

export function goalProblem(targetKg: number, currentKg: number, heightCm: number): "above_current" | "too_low" | null {
  if (targetKg > currentKg) return "above_current";
  if (targetKg < MIN_BMI * (heightCm / 100) ** 2) return "too_low";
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
  const recent = nights.filter((n) => n.date > since(4));
  const week = nights.filter((n) => n.date > since(7));
  const recentAvg = recent.length >= 2 ? avg(recent) : null;
  const weekAvg = week.length >= 3 ? avg(week) : null;
  const spread = week.length >= 3 && weekAvg !== null ? Math.round(Math.sqrt(week.reduce((s, n) => s + (n.asleep - weekAvg) ** 2, 0) / week.length)) : null;
  let advice = "Envoie au moins 2 nuits récentes pour obtenir un conseil.";
  if (recentAvg !== null) {
    if (recentAvg < 390) advice = "Plusieurs nuits courtes : allège la prochaine séance et avance ton coucher.";
    else if (spread !== null && spread > 75) advice = "Durées très variables : vise des heures de coucher et de lever régulières.";
    else advice = "Sommeil correct : tu peux suivre ton programme.";
  }
  return { recentAvg, weekAvg, spread, advice };
}
