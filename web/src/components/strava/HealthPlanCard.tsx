import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createSleepKey, deleteGoal, deleteSleep, getGoalStatus, getHealthPlan, saveGoal, type GoalStatus, type HealthPlan } from "../../api/health";
import { DAY_LABEL, dayPlan, shoppingList, type DayType } from "../../lib/menus";

const WEEK = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];
const DEFAULT_TYPES: DayType[] = ["repos", "courte", "repos", "courte", "repos", "repos", "longue"];
const STORE = "pbp-menu-week";
const ERRORS: Record<string, string> = {
  too_low: "Cette cible est trop basse pour ta taille (IMC inférieur à 20).",
  above_current: "La cible doit être inférieure ou égale à ton poids actuel.",
  no_weighing: "Il faut une pesée Withings avant de fixer un objectif.",
};
const PACE: Record<GoalStatus["pace"], string> = {
  unknown: "Pèse-toi au moins 2 fois cette semaine pour te situer sur la courbe.",
  reached: "🎯 Objectif atteint : on stabilise.",
  too_fast: "⚠️ Tu descends plus vite que prévu : mange davantage, surtout autour des sorties.",
  on_track: "✅ Tu es sur la courbe.",
  behind: "Un peu au-dessus de la courbe : regarde la tendance sur plusieurs semaines, sans te restreindre brutalement.",
};
const kg = (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} kg`;
const hm = (min: number | null) => (min === null ? "—" : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`);
const num = (v: FormDataEntryValue | null) => Number(String(v).replace(",", "."));

function storedTypes(): DayType[] {
  try {
    const l = JSON.parse(localStorage.getItem(STORE) ?? "") as DayType[];
    if (l.length === 7 && l.every((t) => t in DAY_LABEL)) return l;
  } catch {
    /* stockage absent ou vide */
  }
  return DEFAULT_TYPES;
}

export function HealthPlanCard({ weekKg }: { weekKg: number | null }) {
  const [plan, setPlan] = useState<HealthPlan | null>(null);
  const [status, setStatus] = useState<GoalStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [types, setTypes] = useState<DayType[]>(storedTypes);
  const [day, setDay] = useState(() => (new Date().getDay() + 6) % 7);

  const load = useCallback(async () => {
    try {
      setPlan(await getHealthPlan());
      setStatus(await getGoalStatus(weekKg));
    } catch {
      setError("Impossible de charger ton programme.");
    }
  }, [weekKg]);
  useEffect(() => void load(), [load]);

  const run = (action: () => Promise<unknown>) => {
    setError(null);
    action()
      .then(load)
      .catch((e: Error) => setError(ERRORS[e.message] ?? "L'action a échoué."));
  };

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    run(() => saveGoal({ targetKg: num(f.get("targetKg")), heightCm: Math.round(num(f.get("heightCm"))), weeklyKg: num(f.get("weeklyKg")) }));
  }

  function setType(t: DayType) {
    const next = types.map((x, i) => (i === day ? t : x));
    setTypes(next);
    try {
      localStorage.setItem(STORE, JSON.stringify(next));
    } catch {
      /* non mémorisé */
    }
  }

  if (!plan) return error ? <div className="error-banner" role="alert">{error}</div> : null;
  const lighten = !status?.taper && (status?.pace === "on_track" || status?.pace === "behind");
  const today = dayPlan(types[day], day, lighten);

  return (
    <section className="panel">
      <h2 style={{ marginTop: 0 }}>Objectif, menus et sommeil</h2>
      {error && <div className="sv-warn" role="alert">⚠️ {error}</div>}

      <h3>Mon objectif</h3>
      {plan.goal && status && (
        <>
          <p>
            Cible <strong>{kg(plan.goal.targetKg)}</strong> (départ {kg(plan.goal.startKg)}). Repère de la semaine : <strong>{kg(status.plannedKg)}</strong>. Cible prévue le {new Date(status.reachedOn).toLocaleDateString("fr-FR")}.
          </p>
          <p>{status.taper ? "PBP approche : on stabilise, sans restriction." : PACE[status.pace]}</p>
          {status.lateForPbp && <p>⚠️ À ce rythme, la cible tombe après le 1er août. Garde le rythme plutôt que de forcer.</p>}
        </>
      )}
      <form onSubmit={submit} key={plan.goal ? `${plan.goal.targetKg}-${plan.goal.weeklyKg}` : "new"}>
        <label>
          Poids visé (kg) <input name="targetKg" inputMode="decimal" required defaultValue={plan.goal?.targetKg} />
        </label>
        <label>
          Taille (cm) <input name="heightCm" inputMode="numeric" required defaultValue={plan.goal?.heightCm} />
        </label>
        <label>
          Rythme
          <select name="weeklyKg" defaultValue={plan.goal?.weeklyKg ?? 0.3}>
            <option value="0.2">0,2 kg par semaine</option>
            <option value="0.3">0,3 kg par semaine</option>
            <option value="0.5">0,5 kg par semaine</option>
          </select>
        </label>
        <button type="submit" className="ghost">{plan.goal ? "Mettre à jour" : "Fixer mon objectif"}</button>{" "}
        {plan.goal && <button type="button" className="ghost rb-danger" onClick={() => run(deleteGoal)}>Retirer l'objectif</button>}
      </form>
      <p><small>Ce sont des repères généraux. Avant de viser un poids, parles-en à un médecin ou à un diététicien du sport.</small></p>

      <h3>Mes menus</h3>
      <label>
        Jour
        <select value={day} onChange={(e) => setDay(Number(e.target.value))}>
          {WEEK.map((w, i) => <option key={w} value={i}>{w}</option>)}
        </select>
      </label>
      <label>
        Programme du jour
        <select value={types[day]} onChange={(e) => setType(e.target.value as DayType)}>
          {Object.entries(DAY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <ul>
        {today.meals.map((m) => <li key={m.name}><strong>{m.name} :</strong> {m.text}</li>)}
        {today.ride && <li><strong>En roulant :</strong> {today.ride}</li>}
      </ul>
      <p>{today.tip}</p>
      <details>
        <summary>Liste de courses de la semaine</summary>
        <ul>{shoppingList(types).map(([item, n]) => <li key={item}>{item} ({n} repas)</li>)}</ul>
      </details>

      <h3>Mon sommeil</h3>
      <p>
        3 dernières nuits : <strong>{hm(plan.sleep.recentAvg)}</strong> · 7 jours : <strong>{hm(plan.sleep.weekAvg)}</strong>
      </p>
      <p>{plan.sleep.advice}</p>
      <details>
        <summary>Relier mon Apple Watch (raccourci iPhone)</summary>
        <ol>
          <li>Crée ta clé personnelle ci-dessous et copie-la : elle n'est affichée qu'une fois.</li>
          <li>Dans Raccourcis, ajoute « Rechercher des échantillons Santé » : type Sommeil, date de début dans le dernier jour.</li>
          <li>« Répéter pour chaque » échantillon : une action Texte « début;fin;valeur », avec les deux dates au format ISO 8601, heure incluse.</li>
          <li>Après la boucle, « Combiner le texte » les résultats avec des retours à la ligne.</li>
          <li>« Obtenir le contenu de l'URL » : <code>{window.location.origin}/api/health-plan/sleep</code>, méthode POST, en-tête <code>Authorization</code> = <code>Bearer TA_CLÉ</code>, corps JSON avec le champ <code>samples</code> = le texte combiné.</li>
          <li>Dans Automatisation, lance ce raccourci chaque matin.</li>
        </ol>
        <button type="button" className="ghost" onClick={() => run(async () => setToken(await createSleepKey()))}>{plan.hasKey ? "Remplacer ma clé" : "Créer ma clé"}</button>{" "}
        {plan.hasKey && <button type="button" className="ghost rb-danger" onClick={() => confirm("Couper le raccourci et effacer tes nuits ?") && run(async () => { await deleteSleep(); setToken(null); })}>Effacer mon sommeil</button>}
        {token && <p><code style={{ wordBreak: "break-all" }}>{token}</code></p>}
      </details>
    </section>
  );
}
