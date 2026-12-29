import { useCallback, useEffect, useState } from "react";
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

// Ligne visible quand la section est repliée : une alerte passe toujours avant les chiffres.
function closedSummary(data: WithingsData): [string, DisclosureTone] {
  if (data.error) return [`⚠️ ${data.error}`, "warn"];
  if (!data.connected) return ["Relier ma balance Withings", "muted"];
  const alert = data.report?.insights.find((i) => i.level === "alerte") ?? data.report?.insights.find((i) => i.level === "attention");
  if (alert) return [`⚠️ ${alert.title}`, "warn"];
  if (data.goal?.pace === "too_fast" && !data.goal.taper) return ["⚠️ Tu descends plus vite que prévu", "warn"];
  const current = data.report?.weekKg ?? data.report?.latestKg ?? null;
  if (current === null) return ["Aucune pesée récente", "muted"];
  const short = (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} kg`;
  return [`${short(current)}${data.goal ? ` · objectif ${short(data.goal.targetKg)}` : ""}`, "muted"];
}

export function BodyCard() {
  const [data, setData] = useState<WithingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice] = useState(() => RETURN_TEXT[new URLSearchParams(window.location.search).get("withings") ?? ""] ?? null);

  const load = useCallback(() => getWithings().then(setData).catch(() => setError("Impossible de charger les pesées.")), []);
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
                    ["Dernière pesée", fr(r.latestKg, "kg")],
                    ["Moyenne 7 jours", fr(r.weekKg, "kg")],
                    ["Puissance / poids", fr(r.wattsPerKg, "W/kg")],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="sv-card">
                    <div className="sv-label">{label}</div>
                    <div className="sv-big tabular">{value}</div>
                  </div>
                ))}
              </div>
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
