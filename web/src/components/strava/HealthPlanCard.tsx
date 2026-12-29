import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { createSleepKey, deleteGoal, deleteSleep, getHealthPlan, saveGoal, type HealthPlan } from "../../api/health";
import type { WeightGoal, WithingsData } from "../../api/withings";
import { DAY_ICON, DAY_LABEL, MEALS, dayPlan, shoppingList, type DayInput, type DayType } from "../../lib/menus";
import { Disclosure } from "../Disclosure";
import { CopyField } from "./AiConnectors";
import { SleepBars, WeightChart, hm } from "./HealthCharts";

const ERRORS: Record<string, string> = {
  too_low: "Cette cible est trop basse pour ta taille (IMC inférieur à 20).",
  above_current: "La cible doit être inférieure ou égale à ton poids actuel.",
  rate_too_high: "Ce rythme est trop rapide pour ton poids : choisis-en un plus lent.",
  no_weighing: "Il faut une pesée Withings avant de fixer un objectif.",
  invalid: "Vérifie les valeurs saisies.",
};
const PACE: Record<WeightGoal["pace"], [string, string]> = {
  unknown: ["info", "Pèse-toi au moins 2 fois cette semaine pour te situer sur la courbe."],
  reached: ["ok", "Objectif atteint : on stabilise."],
  too_fast: ["alerte", "Tu descends plus vite que prévu : mange davantage, surtout autour des sorties. Si ça continue sans raison, parles-en à un médecin."],
  on_track: ["ok", "Tu es sur la courbe, continue comme ça."],
  behind: ["info", "Un peu au-dessus de la courbe. Regarde la tendance sur plusieurs semaines, sans te restreindre brutalement."],
};
const kg = (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} kg`;
const num = (v: FormDataEntryValue | null) => Number(String(v).replace(",", "."));
const utc = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("fr-FR", { ...o, timeZone: "UTC" });
const isBig = (t?: DayType) => t === "longue" || t === "brevet";

// Choix de la personne sur cet appareil : type de journée et « autre idée », par date.
type Choices = Record<string, { type?: DayType; swaps?: number[] }>;
const STORE = "pbp.menus";
function readChoices(): Choices {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) ?? "{}") as Choices;
    const limit = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    return Object.fromEntries(Object.entries(all).filter(([date]) => date >= limit));
  } catch {
    return {};
  }
}

export function GoalCard({ data, reload }: { data: WithingsData; reload: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const g = data.goal;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
    } catch (e) {
      setError(ERRORS[(e as Error).message] ?? "L'action a échoué : réessaie.");
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(() => saveGoal({ targetKg: num(f.get("targetKg")), heightCm: Math.round(num(f.get("heightCm"))), weeklyKg: num(f.get("weeklyKg")) }));
  }

  const [level, text] = g ? (g.taper ? ["info", "PBP approche : on stabilise, sans restriction."] : PACE[g.pace]) : ["info", ""];
  const current = data.report?.weekKg ?? data.report?.latestKg ?? null;
  return (
    <div className="hp-objective">
      <h3 className="sv-h">Mon objectif</h3>
      {g && (
        <>
          <div className="hp-facts">
            <div><span>Cible</span><b>{kg(g.targetKg)}</b></div>
            <div><span>Reste</span><b>{current === null ? "—" : kg(Math.max(0, current - g.targetKg))}</b></div>
            <div><span>Prévu vers le</span><b>{utc(g.reachedOn, { day: "numeric", month: "short" })}</b></div>
          </div>
          <p className={`sv-insight sv-border-${level}`}>{text}</p>
        </>
      )}
      <WeightChart measures={data.measures} goal={g} />
      {g?.lateForPbp && <p className="sv-sub">À ce rythme, la cible tombe après le 1er août 2027. Mieux vaut arriver en forme à PBP que forcer.</p>}
      <Disclosure title={g ? "Modifier mon objectif" : "Fixer un objectif de poids"} summary={g ? `${g.weeklyKg.toLocaleString("fr-FR")} kg par semaine` : "Facultatif, visible par toi seul"} defaultOpen={!g}>
        <form className="sv-form hp-form" onSubmit={submit} key={g?.startAt ?? "new"}>
          <div className="sv-row">
            <label className="sv-grow">Poids visé (kg)<input name="targetKg" inputMode="decimal" required defaultValue={g?.targetKg} /></label>
            <label className="sv-grow">Taille (cm)<input name="heightCm" inputMode="numeric" required defaultValue={g?.heightCm} /></label>
            <label className="sv-grow">Rythme
              <select name="weeklyKg" defaultValue={g?.weeklyKg ?? 0.3}>
                <option value="0.2">Doux : 0,2 kg par semaine</option>
                <option value="0.3">Conseillé : 0,3 kg par semaine</option>
                <option value="0.5">Soutenu : 0,5 kg par semaine</option>
              </select>
            </label>
          </div>
          {g && <p className="sv-sub">La courbe repartira de ton poids actuel.</p>}
          <div className="sv-actions">
            <button type="submit" className="ghost active" disabled={busy}>{busy ? "Enregistrement…" : g ? "Mettre à jour" : "Fixer mon objectif"}</button>
            {g && <button type="button" className="ghost rb-danger" disabled={busy} onClick={() => confirm("Retirer ton objectif de poids ?") && void run(deleteGoal)}>Retirer</button>}
          </div>
        </form>
      </Disclosure>
      {error && <div className="sv-warn" role="alert">⚠️ {error}</div>}
      <p className="sv-sub">Repères généraux. Avant de viser un poids, parles-en à un médecin ou à un diététicien du sport.</p>
    </div>
  );
}

function MenusCard({ plan, goal, weightKg }: { plan: HealthPlan; goal: WeightGoal | null; weightKg: number | null }) {
  const [choices, setChoices] = useState<Choices>(readChoices);
  const [selected, setSelected] = useState(0);
  const [copied, setCopied] = useState(false);
  const types = plan.days.map((d) => choices[d.date]?.type ?? d.type);
  const days: DayInput[] = plan.days.map((d, i) => ({ date: d.date, type: types[i], eve: isBig(types[i + 1]) && !isBig(types[i]), swaps: choices[d.date]?.swaps ?? [] }));
  const day = days[selected];
  const lighten = Boolean(goal && !goal.taper && (goal.pace === "on_track" || goal.pace === "behind"));
  const menu = dayPlan(day, lighten, weightKg);
  const list = shoppingList(days);
  const why = choices[day.date]?.type ? "Choisi par toi" : plan.days[selected].why;

  function change(patch: Choices[string]) {
    const next = { ...choices, [day.date]: { ...choices[day.date], ...patch } };
    setChoices(next);
    try {
      localStorage.setItem(STORE, JSON.stringify(next));
    } catch {
      /* stockage indisponible : choix gardé jusqu'au rechargement */
    }
  }
  async function copyList() {
    const text = list.map((a) => `${a.aisle}\n${a.items.map(([n]) => `- ${n}`).join("\n")}`).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copie la liste :", text);
    }
  }

  return (
    <Disclosure title="🍽️ Mes menus" summary={`Aujourd'hui : ${DAY_LABEL[days[0].type]}`} storageKey="strava.menus">
      <div className="hp-week" role="group" aria-label="Choisir un jour">
        {days.map((d, i) => (
          <button key={d.date} type="button" aria-pressed={i === selected} onClick={() => setSelected(i)} aria-label={`${utc(d.date, { weekday: "long", day: "numeric", month: "long" })}, ${DAY_LABEL[d.type]}`}>
            <span>{i === 0 ? "Auj." : utc(d.date, { weekday: "short" })}</span>
            <b>{Number(d.date.slice(8))}</b>
            <i aria-hidden="true">{DAY_ICON[d.type]}</i>
          </button>
        ))}
      </div>
      <div className="hp-dayhead">
        <div>
          <strong className="hp-date">{utc(day.date, { weekday: "long", day: "numeric", month: "long" })}</strong>
          {why && <div className="sv-sub">{why}</div>}
        </div>
        <label>
          <span className="sr-only">Type de journée</span>
          <select className="hp-field" value={day.type} onChange={(e) => change({ type: e.target.value as DayType })}>
            {(Object.keys(DAY_LABEL) as DayType[]).map((t) => <option key={t} value={t}>{DAY_LABEL[t]}</option>)}
          </select>
        </label>
      </div>
      <p className="sv-insight sv-border-info">{menu.tip}</p>
      <ul className="hp-meals">
        {menu.meals.map((m, i) => (
          <li key={m.name}>
            <div><span>{m.name}</span>{m.text}</div>
            <button type="button" className="ghost" aria-label={`Autre idée pour : ${m.name}`} title="Autre idée" onClick={() => change({ swaps: MEALS.map((_, k) => (day.swaps[k] ?? 0) + (k === i ? 1 : 0)) })}>↻</button>
          </li>
        ))}
        {menu.ride && <li><div><span>Sur le vélo</span>{menu.ride}</div></li>}
      </ul>
      {menu.grams && (
        <p className="sv-sub">
          Repères pour ta journée : {menu.grams.protein[0]} à {menu.grams.protein[1]} g de protéines, {menu.grams.carbs[0]} à {menu.grams.carbs[1]} g de glucides{isBig(day.type) ? " (vélo compris)" : ""}.
        </p>
      )}
      <Disclosure title="Liste de courses des 7 jours" summary={`${list.reduce((s, a) => s + a.items.length, 0)} produits`}>
        <div className="hp-shop">
          {list.map((a) => (
            <div key={a.aisle}>
              <strong>{a.aisle}</strong>
              {a.items.map(([item, n]) => (
                <label key={item}><input type="checkbox" /> <span>{item}{n > 1 && <small> × {n} repas</small>}</span></label>
              ))}
            </div>
          ))}
        </div>
        <button type="button" className="ghost" onClick={copyList}>{copied ? "✓ Copiée" : "Copier la liste"}</button>
      </Disclosure>
    </Disclosure>
  );
}

function SleepCard({ plan, reload }: { plan: HealthPlan; reload: () => Promise<void> }) {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const has = plan.nights.length > 0;

  async function run(action: () => Promise<void>) {
    setError(false);
    try {
      await action();
      await reload();
    } catch {
      setError(true);
    }
  }
  return (
    <Disclosure
      title="🌙 Mon sommeil"
      summary={has ? `Dernière nuit ${hm(plan.nights[0].asleep)} · 7 nuits ${hm(plan.sleep.weekAvg)}` : plan.hasKey ? "En attente d'une première nuit" : "Relier mon Apple Watch"}
      storageKey="strava.sommeil"
    >
      {has ? (
        <>
          <div className="hp-facts">
            <div><span>Dernière nuit</span><b>{hm(plan.nights[0].asleep)}</b></div>
            <div><span>3 nuits</span><b>{hm(plan.sleep.recentAvg)}</b></div>
            <div><span>7 nuits</span><b>{hm(plan.sleep.weekAvg)}</b></div>
          </div>
          <SleepBars nights={plan.nights} />
          <p className="sv-sub">Pointillés : 7 h, un repère courant chez l'adulte.</p>
          <p>{plan.sleep.advice}</p>
        </>
      ) : (
        <p>{plan.hasKey ? "⏳ Clé créée, aucune nuit reçue pour l'instant. Lance le raccourci une fois à la main pour vérifier." : "Ton Apple Watch peut envoyer tes nuits ici chaque matin, grâce à un raccourci sur ton iPhone. Seules la date et la durée sont enregistrées."}</p>
      )}
      <Disclosure title="Relier mon Apple Watch" summary={has ? "✓ Nuits reçues" : plan.hasKey ? "En attente d'une première nuit" : "Environ 5 minutes"} tone={has ? "ok" : "muted"} defaultOpen={plan.hasKey && !has}>
        <ol className="sv-steps">
          <li>Crée ta clé avec le bouton ci-dessous et copie-la.</li>
          <li>Dans l'app <strong>Raccourcis</strong>, crée un raccourci avec l'action <strong>Rechercher des échantillons de santé</strong> : type « Sommeil », date de début dans le dernier jour.</li>
          <li>Ajoute <strong>Répéter avec chaque élément</strong>. Dedans, une action <strong>Texte</strong> : date de début, point-virgule, date de fin, point-virgule, valeur. Règle les deux dates au format <strong>ISO 8601</strong> avec l'heure.</li>
          <li>Après la boucle, ajoute <strong>Combiner le texte</strong> avec de nouvelles lignes.</li>
          <li>Ajoute <strong>Obtenir le contenu de l'URL</strong> : méthode POST, en-tête <code>Authorization</code> avec la ligne ci-dessous, corps JSON avec un champ texte <code>samples</code> contenant le texte combiné.</li>
          <li>Dans l'onglet <strong>Automatisation</strong>, lance-le chaque matin, sans confirmation.</li>
        </ol>
        <div className="hp-setup">
          <CopyField label="Adresse à appeler" value={`${window.location.origin}/api/health-plan/sleep`} />
          {token && (
            <>
              <CopyField label="Valeur de l'en-tête Authorization" value={`Bearer ${token}`} />
              <p className="sv-sub">Copie cette ligne maintenant : elle ne sera plus affichée. Ne la partage pas.</p>
            </>
          )}
          <div className="sv-actions">
            <button type="button" className="ghost" onClick={() => (!plan.hasKey || confirm("L'ancienne clé ne marchera plus. Continuer ?")) && void run(async () => setToken(await createSleepKey()))}>{plan.hasKey ? "Remplacer ma clé" : "Créer ma clé"}</button>
            {(plan.hasKey || has) && <button type="button" className="ghost rb-danger" onClick={() => confirm("Couper le raccourci et effacer tes nuits ?") && void run(async () => { await deleteSleep(); setToken(null); })}>Tout effacer</button>}
          </div>
          {error && <div className="sv-warn" role="alert">⚠️ L'action a échoué : réessaie.</div>}
        </div>
      </Disclosure>
    </Disclosure>
  );
}

// Conseil du jour toujours visible, puis poids (`children`), menus et sommeil, repliables.
export function HealthPlanCards({ data, children }: { data: WithingsData; children: ReactNode }) {
  const [plan, setPlan] = useState<HealthPlan | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => getHealthPlan().then((p) => { setPlan(p); setFailed(false); }).catch(() => setFailed(true)), []);
  useEffect(() => void load(), [load]);

  if (!plan && !failed) return null; // tout s'affiche d'un coup, sans décaler la page
  return (
    <>
      {plan && (
        <section className={`panel hp-today sv-border-${plan.advice.level}`}>
          <div className="sv-label">Conseil du jour</div>
          <p className="sv-headline">{plan.advice.title}</p>
          <p>{plan.advice.text}</p>
        </section>
      )}
      {failed && !plan && <div className="error-banner" role="alert">Impossible de charger tes menus et ton sommeil.</div>}
      <section className="panel">
        {children}
        {plan && <MenusCard plan={plan} goal={data.goal} weightKg={data.report?.weekKg ?? data.report?.latestKg ?? null} />}
        {plan && <SleepCard plan={plan} reload={load} />}
      </section>
    </>
  );
}
