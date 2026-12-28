import { useEffect, useRef, useState } from "react";
import type { HealthPlan } from "../../api/health";
import type { WeightGoal, WithingsData } from "../../api/withings";

const DAY = 86_400_000;
const kg = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
const shortDate = (t: number) => new Date(t).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
export const hm = (min: number | null) => (min === null ? "—" : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`);

// Le dessin prend la largeur réelle : les textes gardent leur taille sur téléphone.
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

// Pesées (points), moyenne glissante sur 7 jours (trait plein) et courbe de l'objectif (pointillés).
export function WeightChart({ measures, goal }: { measures: WithingsData["measures"]; goal: WeightGoal | null }) {
  const [ref, W] = useWidth();
  const pts = measures.filter((m) => m.weightKg !== undefined).map((m) => ({ t: Date.parse(m.at), v: m.weightKg! })).sort((a, b) => a.t - b.t);
  if (!pts.length || (!goal && pts.length < 2)) return null;
  const H = 220, L = 30, R = 12, T = 14, B = 26;
  const start = goal ? Date.parse(goal.startAt) : pts[0].t;
  const end = goal ? Date.parse(goal.reachedOn) : pts[pts.length - 1].t;
  // Avec un objectif, on garde un mois de recul avant son départ.
  const t0 = goal ? Math.max(pts[0].t, start - 30 * DAY) : pts[0].t;
  const t1 = Math.max(end, pts[pts.length - 1].t, t0 + 7 * DAY);
  const shown = pts.filter((p) => p.t >= t0);
  const values = [...shown.map((p) => p.v), ...(goal ? [goal.targetKg, goal.startKg] : [])];
  const lo = Math.floor(Math.min(...values) - 0.5), hi = Math.ceil(Math.max(...values) + 0.5);
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const avg = shown.map((p) => {
    const w = pts.filter((q) => q.t <= p.t && q.t > p.t - 7 * DAY);
    return { t: p.t, v: w.reduce((s, q) => s + q.v, 0) / w.length };
  });
  const last = avg[avg.length - 1];
  const step = Math.max(1, Math.ceil((hi - lo) / 5));
  const grid = Array.from({ length: Math.floor((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
  const now = Date.now();
  return (
    <div ref={ref} className="hp-chart">
      {W > 0 && <svg width={W} height={H} role="img" aria-label={`Évolution du poids. Moyenne actuelle ${kg(last.v)} kg${goal ? `, cible ${kg(goal.targetKg)} kg vers le ${shortDate(end)}` : ""}.`}>
        {grid.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="sv-grid" />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" className="hp-axis">{v}</text>
          </g>
        ))}
        {goal && <path d={`M${x(start)},${y(goal.startKg)} L${x(end)},${y(goal.targetKg)}`} className="hp-goal" />}
        {goal && now > t0 && now < t1 && <line x1={x(now)} x2={x(now)} y1={T} y2={H - B} className="hp-now" />}
        {shown.map((p) => <circle key={p.t} cx={x(p.t)} cy={y(p.v)} r={2.5} className="hp-dot" />)}
        <path d={avg.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ")} className="sv-line" fill="none" />
        <circle cx={x(last.t)} cy={y(last.v)} r={4.5} className="sv-dot" />
        <text x={L} y={H - 8} className="hp-axis">{shortDate(t0)}</text>
        <text x={W - R} y={H - 8} textAnchor="end" className="hp-axis">{shortDate(t1)}</text>
      </svg>}
      <div className="sv-legend">
        <span><i className="hp-key-dot" /> Pesées</span>
        <span><i className="sv-key sv-key-line" /> Moyenne 7 jours</span>
        {goal && <span><i className="hp-key-goal" /> Courbe cible</span>}
      </div>
    </div>
  );
}

// Les 14 dernières nuits (7 sur téléphone) ; le trait marque 7 h, repère courant chez l'adulte.
export function SleepBars({ nights }: { nights: HealthPlan["nights"] }) {
  const [ref, W] = useWidth();
  const H = 140, T = 18, B = 20;
  const list = nights.slice(0, W < 480 ? 7 : 14).reverse();
  const max = Math.max(540, ...list.map((n) => n.asleep));
  const step = W / Math.max(7, list.length);
  const h = (m: number) => (m / max) * (H - T - B);
  return (
    <div ref={ref} className="hp-chart">
    {W > 0 && <svg width={W} height={H} role="img" aria-label={`Durée des ${list.length} dernières nuits. Dernière nuit : ${hm(list[list.length - 1].asleep)}.`}>
      <line x1={0} x2={W} y1={H - B - h(420)} y2={H - B - h(420)} className="hp-now" />
      {list.map((n, i) => (
        <g key={n.date}>
          <rect x={i * step + step * 0.18} width={step * 0.64} y={H - B - h(n.asleep)} height={h(n.asleep)} rx={4} className={n.asleep < 390 ? "hp-short" : "hp-night"} />
          <text x={i * step + step / 2} y={H - B - h(n.asleep) - 4} textAnchor="middle" className="hp-axis hp-halo">{`${Math.floor(n.asleep / 60)}h${String(n.asleep % 60).padStart(2, "0")}`}</text>
          <text x={i * step + step / 2} y={H - 5} textAnchor="middle" className="hp-axis">{Number(n.date.slice(8))}</text>
        </g>
      ))}
    </svg>}
    </div>
  );
}
