import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, BedDouble, Check, Lock, Paperclip, Plus, Ticket } from "lucide-react";
import { useBrmDossier } from "../hooks/useBrmDossier";
import { useBrmEvents } from "../hooks/useBrmEvents";
import { listCatalog, type CatalogEvent } from "../api/brmCatalog";
import type { Dossier, DossierFile, DossierStatut } from "../api/brmDossier";
import { LogementCard } from "../components/dossier/LogementCard";
import { Pieces } from "../components/dossier/Pieces";
import {
  ETAPES,
  STATUTS,
  addDays,
  conseilHebergement,
  daysUntil,
  formatLong,
  isComplete,
  isHttpUrl,
  saveErrorMessage,
  toForm,
  toInput,
  type LogementForm,
} from "../components/dossier/utils";

interface EventInfo {
  distance: number;
  lieu: string;
  date: string;
  detail?: string;
}

export function DossierPage() {
  const { brmEventId } = useParams<{ brmEventId: string }>();
  const id = brmEventId ?? "";
  const dossierApi = useBrmDossier(id);
  const brm = useBrmEvents();

  // Clé « cat-<id> » : BRM du calendrier ; sinon BRM perso du tableau de bord.
  const catalogId = /^cat-([0-9a-f]{16})$/.exec(id)?.[1] ?? null;
  const [catalogEvent, setCatalogEvent] = useState<CatalogEvent | null>(null);
  useEffect(() => {
    if (!catalogId) return;
    let cancelled = false;
    listCatalog()
      .then((r) => !cancelled && setCatalogEvent(r.events.find((e) => e.id === catalogId) ?? null))
      .catch(() => undefined); // l'en-tête est facultatif : le dossier reste utilisable sans
    return () => {
      cancelled = true;
    };
  }, [catalogId]);
  const personal = catalogId ? undefined : brm.events?.find((e) => e.id === id);
  const event: EventInfo | undefined = catalogEvent
    ? {
        distance: catalogEvent.distance,
        lieu: catalogEvent.ville,
        date: catalogEvent.date,
        detail: [catalogEvent.club, catalogEvent.departement].filter(Boolean).join(" · "),
      }
    : personal
      ? { distance: personal.distance, lieu: personal.lieu, date: personal.date }
      : undefined;

  const { dossier, loading, error } = dossierApi;

  return (
    <div className="wrap-wide dz">
      <Link to={catalogId ? "/calendrier" : "/"} className="dz-back">
        <ArrowLeft size={16} aria-hidden="true" />
        {catalogId ? "Calendrier" : "Tableau de bord"}
      </Link>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {loading && <div className="dz-skeleton" aria-busy="true" aria-label="Chargement du dossier" />}
      {!loading && !error && dossier !== undefined && <DossierEditor key={id} brmEventId={id} initial={dossier} event={event} api={dossierApi} />}
    </div>
  );
}

type Api = ReturnType<typeof useBrmDossier>;

interface Inscription {
  statut: DossierStatut;
  lien: string;
  numero: string;
  notes: string;
}

function DossierEditor({ brmEventId, initial, event, api }: { brmEventId: string; initial: Dossier | null; event?: EventInfo; api: Api }) {
  const { files, save, upload, remove, addLogement, removeLogement } = api;

  // Saisie lue une seule fois : ajouter une pièce ou un logement n'écrase jamais ce qui est en cours.
  const start = useMemo(
    () => ({
      insc: {
        statut: initial?.inscriptionStatut ?? "a-faire",
        lien: initial?.inscriptionLien ?? "",
        numero: initial?.inscriptionNumero ?? "",
        notes: initial?.inscriptionNotes ?? "",
      } as Inscription,
      logements: (initial?.hebergements ?? []).map(toForm),
    }),
    [initial],
  );
  const [insc, setInsc] = useState<Inscription>(start.insc);
  const [logements, setLogements] = useState<LogementForm[]>(start.logements);
  // Dernier état connu du serveur, pour savoir s'il reste des modifications à enregistrer.
  const [saved, setSaved] = useState(start);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(start.logements.map((l) => [l.id, !isComplete(l)])),
  );
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const dirty = JSON.stringify({ insc, logements }) !== JSON.stringify({ insc: saved.insc, logements: saved.logements });

  // Prévenir avant de quitter la page avec des modifications non enregistrées.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  useEffect(() => {
    if (!toast?.ok) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const handleSave = useCallback(
    async (e?: FormEvent) => {
      e?.preventDefault();
      if (busy) return;
      setBusy(true);
      setToast(null);
      try {
        await save({
          inscriptionStatut: insc.statut,
          inscriptionLien: insc.lien,
          inscriptionNumero: insc.numero,
          inscriptionNotes: insc.notes,
          hebergements: logements.map(toInput),
        });
        setSaved({ insc, logements });
        setToast({ ok: true, text: "Dossier enregistré" });
      } catch (err) {
        setToast({ ok: false, text: saveErrorMessage(err) });
      } finally {
        setBusy(false);
      }
    },
    [busy, insc, logements, save],
  );

  // Ctrl/Cmd + S : enregistrer.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (dirty) handleSave();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [dirty, handleSave]);

  async function handleAdd(libelle?: string) {
    setAdding(true);
    setToast(null);
    try {
      const h = await addLogement(libelle);
      const blank = toForm(h);
      // « Veille du départ » : dates proposées d'après la date du BRM (modifiables).
      const prefilled =
        libelle === "Veille du départ" && event?.date ? { ...blank, arrivee: addDays(event.date, -1), depart: event.date.slice(0, 10) } : blank;
      setLogements((prev) => [...prev, prefilled]);
      setSaved((prev) => ({ ...prev, logements: [...prev.logements, blank] }));
      setExpanded((prev) => ({ ...prev, [h.id]: true }));
    } catch {
      setToast({ ok: false, text: "Impossible d'ajouter un logement (6 au maximum)." });
    } finally {
      setAdding(false);
    }
  }

  async function handleDelete(l: LogementForm, index: number) {
    const name = l.libelle.trim() || `Logement ${index + 1}`;
    const nb = filesOf(l.id, index).length;
    const extra = nb ? `\n\nSes ${nb} pièce${nb > 1 ? "s" : ""} ne ser${nb > 1 ? "ont" : "a"} pas supprimée${nb > 1 ? "s" : ""} : elle${nb > 1 ? "s" : ""} passer${nb > 1 ? "ont" : "a"} dans « Autres documents ».` : "";
    if (!confirm(`Supprimer « ${name} » ?${extra}`)) return;
    try {
      await removeLogement(l.id);
      setLogements((prev) => prev.filter((x) => x.id !== l.id));
      setSaved((prev) => ({ ...prev, logements: prev.logements.filter((x) => x.id !== l.id) }));
    } catch {
      setToast({ ok: false, text: "Suppression impossible, réessaie." });
    }
  }

  function move(index: number, delta: -1 | 1) {
    setLogements((prev) => {
      const next = [...prev];
      const [it] = next.splice(index, 1);
      next.splice(index + delta, 0, it);
      return next;
    });
  }

  const patchLogement = (lid: string) => (patch: Partial<LogementForm>) =>
    setLogements((prev) => prev.map((x) => (x.id === lid ? { ...x, ...patch } : x)));

  // Pièces d'un logement ; une ancienne pièce sans logement précis va au premier.
  const filesOf = (lid: string, index: number): DossierFile[] =>
    files.filter((f) => f.kind === "hebergement" && (f.hebergementId === lid || (index === 0 && !f.hebergementId)));
  const otherFiles = files.filter((f) => f.kind === "autre" || (f.kind === "hebergement" && f.hebergementId && !logements.some((l) => l.id === f.hebergementId)));
  const inscFiles = files.filter((f) => f.kind === "inscription");

  const completeCount = logements.filter(isComplete).length;
  const statut = STATUTS.find((s) => s.value === insc.statut)!;
  const steps = [
    { label: "Inscription", done: insc.statut === "inscrit" || insc.statut === "confirme", detail: statut.label },
    {
      label: "Hébergement",
      done: logements.length > 0 && completeCount === logements.length,
      detail: logements.length ? `${completeCount}/${logements.length} complet${completeCount > 1 ? "s" : ""}` : "Aucun",
    },
    { label: "Documents", done: files.length > 0, detail: files.length ? `${files.length} pièce${files.length > 1 ? "s" : ""}` : "Aucun" },
  ];
  const progress = steps.filter((s) => s.done).length;
  const j = event ? daysUntil(event.date) : null;
  const usedEtapes = new Set(logements.map((l) => l.libelle));

  return (
    <form onSubmit={handleSave} className="dz-form">
      <header className="dz-hero">
        <div className="dz-hero-main">
          <div className="dz-eyebrow">Mon dossier</div>
          <h1 className="dz-title">
            {event ? event.lieu : "BRM"}
            {event && (
              <span className={`gb-dist gb-dist-${event.distance}`}>
                {event.distance}
                <small>km</small>
              </span>
            )}
          </h1>
          {event && (
            <p className="dz-meta">
              <span className="dz-date">{formatLong(event.date)}</span>
              {j !== null && j >= 0 && <span className="dz-j">J-{j}</span>}
              {event.detail && <span className="dz-muted">{event.detail}</span>}
            </p>
          )}
          <p className="dz-private">
            <Lock size={13} aria-hidden="true" />
            Privé — visible de toi seul. Ni carte bancaire, ni pièce d'identité, ni mot de passe.
          </p>
        </div>
        <ol className="dz-steps" aria-label={`Avancement : ${progress} sur 3`}>
          {steps.map((s) => (
            <li key={s.label} className={s.done ? "is-done" : ""}>
              <span className="dz-step-dot" aria-hidden="true">
                {s.done && <Check size={13} strokeWidth={3} />}
              </span>
              <span className="dz-step-label">{s.label}</span>
              <span className="dz-step-detail">{s.detail}</span>
            </li>
          ))}
        </ol>
      </header>

      {/* Inscription */}
      <section className="dz-card" aria-labelledby="dz-insc">
        <div className="dz-card-head">
          <span className="dz-card-icon">
            <Ticket size={18} aria-hidden="true" />
          </span>
          <h2 id="dz-insc">Inscription</h2>
        </div>
        <div className="dz-segment" role="radiogroup" aria-label="Statut de l'inscription">
          {STATUTS.map((s) => (
            <button
              key={s.value}
              type="button"
              role="radio"
              aria-checked={insc.statut === s.value}
              className={`dz-seg tone-${s.tone}${insc.statut === s.value ? " is-on" : ""}`}
              onClick={() => setInsc({ ...insc, statut: s.value })}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div className="dz-grid">
          <div className="dz-field">
            <label htmlFor="dz-insc-lien">Lien d'inscription</label>
            <input id="dz-insc-lien" type="url" inputMode="url" placeholder="https://…" value={insc.lien} onChange={(e) => setInsc({ ...insc, lien: e.target.value })} />
            {isHttpUrl(insc.lien) && (
              <span className="dz-links">
                <a href={insc.lien.trim()} target="_blank" rel="noopener noreferrer">
                  Ouvrir la page d'inscription ↗
                </a>
              </span>
            )}
          </div>
          <div className="dz-field">
            <label htmlFor="dz-insc-num">N° de dossard ou de confirmation</label>
            <input id="dz-insc-num" type="text" maxLength={60} value={insc.numero} onChange={(e) => setInsc({ ...insc, numero: e.target.value })} />
          </div>
        </div>
        <div className="dz-field">
          <label htmlFor="dz-insc-notes">Notes</label>
          <textarea id="dz-insc-notes" rows={2} maxLength={2000} placeholder="Paiement, carte de route à retirer, horaires…" value={insc.notes} onChange={(e) => setInsc({ ...insc, notes: e.target.value })} />
        </div>
        <div className="dz-field">
          <span className="dz-label">Confirmation et reçu</span>
          <Pieces brmEventId={brmEventId} files={inscFiles} label="Ajouter la confirmation d'inscription" onUpload={(f) => upload("inscription", f)} onRemove={remove} />
        </div>
      </section>

      {/* Hébergements */}
      <section className="dz-card" aria-labelledby="dz-heb">
        <div className="dz-card-head">
          <span className="dz-card-icon">
            <BedDouble size={18} aria-hidden="true" />
          </span>
          <h2 id="dz-heb">Hébergements</h2>
          {logements.length > 0 && <span className="dz-count">{logements.length}</span>}
        </div>
        <p className="dz-help">{conseilHebergement(event?.distance)}</p>

        {logements.length === 0 && <div className="dz-empty">Aucun hébergement pour l'instant.</div>}

        <div className="dz-lodgings">
          {logements.map((l, i) => (
            <LogementCard
              key={l.id}
              index={i}
              count={logements.length}
              value={l}
              expanded={!!expanded[l.id]}
              brmEventId={brmEventId}
              files={filesOf(l.id, i)}
              onChange={patchLogement(l.id)}
              onToggle={() => setExpanded((p) => ({ ...p, [l.id]: !p[l.id] }))}
              onMove={(d) => move(i, d)}
              onDelete={() => handleDelete(l, i)}
              onUpload={(f) => upload("hebergement", f, l.id)}
              onRemoveFile={remove}
            />
          ))}
        </div>

        {logements.length < 6 && (
          <div className="dz-add">
            <span className="dz-add-label">
              <Plus size={16} aria-hidden="true" /> Ajouter un logement
            </span>
            <div className="dz-chips">
              {ETAPES.filter((e) => !usedEtapes.has(e)).map((e) => (
                <button key={e} type="button" className="dz-chip" disabled={adding} onClick={() => handleAdd(e)}>
                  {e}
                </button>
              ))}
              <button type="button" className="dz-chip" disabled={adding} onClick={() => handleAdd()}>
                Autre étape
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Autres documents */}
      <section className="dz-card" aria-labelledby="dz-autres">
        <div className="dz-card-head">
          <span className="dz-card-icon">
            <Paperclip size={18} aria-hidden="true" />
          </span>
          <h2 id="dz-autres">Autres documents</h2>
        </div>
        <p className="dz-help">Billets de train, certificat médical, licence, assurance…</p>
        <Pieces brmEventId={brmEventId} files={otherFiles} label="Ajouter un document" onUpload={(f) => upload("autre", f)} onRemove={remove} />
      </section>

      <div className={`dz-savebar${dirty ? " is-dirty" : ""}${dirty || toast ? " is-floating" : ""}`}>
        <span className="dz-savebar-state" role={toast && !toast.ok ? "alert" : "status"}>
          {toast ? (
            <span className={toast.ok ? "is-ok" : "is-bad"}>
              {toast.ok && <Check size={15} strokeWidth={3} aria-hidden="true" />} {toast.text}
            </span>
          ) : dirty ? (
            "Modifications non enregistrées"
          ) : (
            <span className="is-ok">
              <Check size={15} strokeWidth={3} aria-hidden="true" /> Tout est enregistré
            </span>
          )}
        </span>
        <button type="submit" className="dz-btn is-primary" disabled={busy || !dirty}>
          {busy ? "Enregistrement…" : "Enregistrer"}
        </button>
      </div>
    </form>
  );
}
