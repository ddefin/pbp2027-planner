import { useCallback, useEffect, useRef, useState } from "react";
import { Disclosure, type DisclosureTone } from "../Disclosure";
import { GoalCard, HealthPlanCards } from "./HealthPlanCard";
import { disconnectWithings, getWithings, getWithingsConnectUrl, type WithingsData } from "../../api/withings";

const RETURN_TEXT: Record<string, string> = {
  ok: "✓ Balance Withings reliée.",
  denied: "Connexion refusée sur Withings.",
  invalid: "Lien de retour expiré ou invalide : relance la connexion.",
  error: "Withings a refusé la connexion : réessaie.",
};

const ICON = { ok: "✅", attention: "⚠️", alerte: "🚨", info: "ℹ️" } as const;
const fr = (n: number | null | undefined, unit: string) => (n === null || n === undefined ? "—" : `${n.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} ${unit}`);

// « aujourd'hui », « hier », sinon « mer. 30 déc. » (heure de l'appareil).
function weighedOn(iso: string, withTime: boolean): string {
  const d = new Date(iso);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(new Date()) - midnight(d)) / 86_400_000);
  const day = days === 0 ? "aujourd'hui" : days === 1 ? "hier" : d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short", ...(days > 300 ? { year: "numeric" } : {}) });
  return withTime ? `${day} à ${clock(d)}` : day;
}
const clock = (d: Date) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const REFRESH_AFTER_MS = 60_000;

// Ligne visible quand la section est repliée : une alerte passe toujours avant les chiffres.
function closedSummary(data: WithingsData): [string, DisclosureTone] {
  if (data.error) return [`⚠️ ${data.error}`, "warn"];
  if (!data.connected) return ["Relier ma balance Withings", "muted"];
  const alert = data.report?.insights.find((i) => i.level === "alerte") ?? data.report?.insights.find((i) => i.level === "attention");
  if (alert) return [`⚠️ ${alert.title}`, "warn"];
  if (data.goal?.pace === "too_fast" && !data.goal.taper) return ["⚠️ Tu descends plus vite que prévu", "warn"];
  // La dernière pesée, datée : la moyenne sur 7 jours laissait croire qu'elle manquait.
  const current = data.report?.latestKg ?? null;
  const at = data.report?.latestAt;
  if (current === null || !at) return ["Aucune pesée récente", "muted"];
  const short = (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} kg`;
  return [`${short(current)} ${weighedOn(at, false)}${data.goal ? ` · objectif ${short(data.goal.targetKg)}` : ""}`, "muted"];
}

export function BodyCard() {
  const [data, setData] = useState<WithingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice] = useState(() => RETURN_TEXT[new URLSearchParams(window.location.search).get("withings") ?? ""] ?? null);

  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [checking, setChecking] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const lastTry = useRef(0);
  const loaded = useRef(false);

  const load = useCallback(async () => {
    lastTry.current = Date.now();
    setChecking(true);
    try {
      const next = await getWithings();
      // Panne passagère lors d'une actualisation : on garde les pesées déjà affichées.
      if (next.error && loaded.current) return setRefreshFailed(true);
      loaded.current = !next.error;
      setData(next);
      setCheckedAt(new Date());
      setRefreshFailed(false);
    } catch {
      if (loaded.current) setRefreshFailed(true);
      else setError("Impossible de charger les pesées.");
    } finally {
      setChecking(false);
    }
  }, []);
  // Appli laissée ouverte puis rouverte : relire la balance, sans recharger la page.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastTry.current > REFRESH_AFTER_MS) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("withings")) window.history.replaceState(null, "", `${window.location.pathname}#strava`);
    void load();
  }, [load]);

  async function connect() {
    try {
      window.location.href = await getWithingsConnectUrl();
    } catch {
      setError("La connexion Withings n'est pas disponible.");
    }
  }

  async function disconnect() {
    if (!confirm("Déconnecter la balance Withings ?")) return;
    await disconnectWithings().catch(() => setError("Déconnexion impossible."));
    void load();
  }

  if (error) return <div className="error-banner" role="alert">{error}</div>;
  if (!data || !data.configured) return null;
  const r = data.report;
  const [summary, tone] = closedSummary(data);
  const weight = (
      <Disclosure title="⚖️ Poids et récupération" summary={summary} tone={tone} defaultOpen={Boolean(notice || data.error)} storageKey="strava.poids">
      {notice && <div className="sv-notice" role="status">{notice}</div>}
      {data.error && <div className="sv-warn">⚠️ {data.error}</div>}
      {!data.connected ? (
        <>
          <p>Relie ta balance Withings pour suivre ton poids à côté de ta charge d'entraînement. Tes pesées ne sont visibles que par toi et ne sont pas enregistrées sur le site.</p>
          <button type="button" className="ghost" onClick={connect}>Connecter Withings</button>
        </>
      ) : (
        <>
          {r && (
            <>
              <div className="sv-bento">
                {(
                  [
                    ["Dernière pesée", fr(r.latestKg, "kg"), r.latestAt && weighedOn(r.latestAt, true)],
                    ["Moyenne 7 jours", fr(r.weekKg, "kg"), null],
                    ["Puissance / poids", fr(r.wattsPerKg, "W/kg"), null],
                  ] as const
                ).map(([label, value, detail]) => (
                  <div key={label} className="sv-card">
                    <div className="sv-label">{label}</div>
                    <div className="sv-big tabular">{value}</div>
                    {detail && <div className="sv-sub">{detail}</div>}
                  </div>
                ))}
              </div>
              <div className="hp-refresh">
                <button type="button" className="ghost" onClick={() => void load()} disabled={checking}>{checking ? "Lecture…" : "Actualiser"}</button>
                <span className="sv-sub" role="status">{refreshFailed ? "⚠️ Withings ne répond pas, réessaie dans quelques minutes." : checkedAt ? `Balance relue à ${clock(checkedAt)}` : ""}</span>
              </div>
              <p className="sv-sub">Une pesée manque ? Ouvre l'appli Withings : si elle n'y est pas, regarde dans « Mesures inconnues » et attribue-la à ton profil.</p>
              {r.insights.map((i) => (
                <p key={i.title}>
                  <span aria-hidden="true">{ICON[i.level]} </span>
                  <strong>{i.title}.</strong> {i.text}
                </p>
              ))}
            </>
          )}
          {!data.error && <GoalCard data={data} reload={load} />}
          <div className="sv-actions">
            <button type="button" className="ghost rb-danger" onClick={disconnect}>Déconnecter la balance</button>
          </div>
        </>
      )}
      </Disclosure>
  );
  if (!data.connected || data.error) return <section className="panel">{weight}</section>;
  return <HealthPlanCards data={data}>{weight}</HealthPlanCards>;
}
