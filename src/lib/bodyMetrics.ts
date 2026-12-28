import type { Fitness } from "./stravaMetrics.js";
import type { Insight } from "./stravaCoach.js";

// Règles transparentes croisant les pesées Withings et la charge Strava. Aucun objectif
// de poids ni conseil de régime : seulement des signaux de récupération et d'hydratation.

export interface Weighing {
  at: string; // ISO
  weightKg?: number;
}

export interface BodyReport {
  latestKg: number | null;
  latestAt: string | null;
  weekKg: number | null; // moyenne des 7 derniers jours
  changePct: number | null; // par rapport aux 3 semaines précédentes
  wattsPerKg: number | null; // FTP / dernier poids
  insights: Insight[];
}

const DAY = 86_400_000;
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
const fr = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 1 });

export function bodyReport(list: Weighing[], fit: Fitness | null, ftp: number | null, now = Date.now()): BodyReport {
  const all = list.filter((m): m is Weighing & { weightKg: number } => m.weightKg !== undefined).sort((a, b) => b.at.localeCompare(a.at));
  const between = (from: number, to: number) => all.filter((m) => now - Date.parse(m.at) >= from * DAY && now - Date.parse(m.at) < to * DAY);
  // Au moins 2 pesées par fenêtre : une seule mesure varie trop d'un jour à l'autre.
  const avg = (l: { weightKg: number }[]) => (l.length >= 2 ? l.reduce((s, m) => s + m.weightKg, 0) / l.length : null);
  const week = avg(between(0, 7));
  const before = avg(between(7, 28));
  const change = week !== null && before !== null ? ((week - before) / before) * 100 : null;
  const latest = all[0] ?? null;
  const insights: Insight[] = [];

  if (change === null) {
    insights.push({ level: "info", title: "Tendance à venir", text: "Il faut au moins 2 pesées sur les 7 derniers jours et 2 sur les 3 semaines précédentes pour dégager une tendance." });
  } else if (change <= -2) {
    const loaded = fit !== null && ((fit.acwr !== null && fit.acwr > 1.3) || fit.tsb <= -20);
    insights.push({
      level: loaded ? "alerte" : "attention",
      title: loaded ? "Poids en baisse et forte charge" : "Poids en baisse rapide",
      text: `Ta moyenne sur 7 jours a baissé de ${fr(-change)} %${loaded ? " alors que ta charge d'entraînement est élevée" : ""}. Vérifie que tu manges et bois assez autour des sorties et privilégie la récupération. Si la baisse continue sans raison, parles-en à un médecin.`,
    });
  } else if (change >= 2) {
    insights.push({ level: "info", title: "Poids en hausse", text: `Ta moyenne sur 7 jours a augmenté de ${fr(change)} %. Après une grosse sortie, c'est souvent de l'eau retenue : regarde la tendance sur plusieurs semaines.` });
  } else {
    insights.push({ level: "ok", title: "Poids stable", text: "Ta moyenne sur 7 jours est proche de celle des 3 semaines précédentes." });
  }

  return {
    latestKg: latest?.weightKg ?? null,
    latestAt: latest?.at ?? null,
    weekKg: week === null ? null : round(week, 1),
    changePct: change === null ? null : round(change, 1),
    wattsPerKg: latest && ftp ? round(ftp / latest.weightKg, 2) : null,
    insights,
  };
}
