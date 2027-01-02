import { AgendaMenu } from "../components/groupBrm/Agenda";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, BedDouble, Check, Lock, Paperclip, Plus, Ticket, Users } from "lucide-react";
import { useBrmDossier } from "../hooks/useBrmDossier";
import { useBrmEvents } from "../hooks/useBrmEvents";
import { listCatalog, type CatalogEvent } from "../api/brmCatalog";
import { deleteDossierFile, setHebergementPartage, uploadDossierFile, type Dossier, type DossierFile, type DossierStatut } from "../api/brmDossier";
import { getEquipe, inviter, quitterEquipe, saveHebergementCommun, saveOrganisation, type Equipe, type EquipeMembre, type HebergementCommun } from "../api/brmEquipe";
import { EquipeCard, toOrgForm, type OrgForm } from "../components/dossier/EquipeCard";
import { LogementCard } from "../components/dossier/LogementCard";
import { Visibility } from "../components/dossier/Visibility";
import { Pieces } from "../components/dossier/Pieces";
import {
  ETAPES,
  STATUTS,
  addDays,
  conseilHebergement,
  daysUntil,
  formatLong,
  isComplete,
  diffLogement,
  isHttpUrl,
  joinNames,
  saveErrorMessage,
  sameLogement,
  toForm,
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

  const { dossier, loading, error, refresh } = dossierApi;

  // Équipe (brevets du calendrier seulement) : undefined = chargement.
  const [equipe, setEquipe] = useState<Equipe | null | undefined>(catalogId ? undefined : null);
  const loadEquipe = useCallback(async () => {
    if (!catalogId) return;
    try {
      setEquipe(await getEquipe(id));
    } catch {
      setEquipe(null);
    }
  }, [catalogId, id]);
  useEffect(() => {
    loadEquipe();
  }, [loadEquipe]);

  // Rechargement complet (après avoir quitté l'équipe, ou au retour sur l'onglet s'il n'y a
  // rien en cours de saisie) : l'éditeur repart des données à jour.
  const [version, setVersion] = useState(0);
  const dirtyRef = useRef(false);
  const lastLoad = useRef(Date.now());
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const reload = useCallback(async () => {
    lastLoad.current = Date.now();
    await Promise.all([refresh(), loadEquipe()]);
    setVersion((v) => v + 1);
  }, [refresh, loadEquipe]);
  useEffect(() => {
    const h = () => {
      if (document.visibilityState === "visible" && !dirtyRef.current && Date.now() - lastLoad.current > 20_000) reload();
    };
    document.addEventListener("visibilitychange", h);
    return () => document.removeEventListener("visibilitychange", h);
  }, [reload]);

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
      {!loading && !error && dossier !== undefined && equipe !== undefined && (
        <DossierEditor
          key={`${id}-${version}`}
          brmEventId={id}
          initial={dossier}
          initialEquipe={equipe}
          teamEnabled={!!catalogId}
          event={event}
          agenda={catalogEvent}
          api={dossierApi}
          expanded={expanded}
          setExpanded={setExpanded}
          onDirtyChange={(d) => {
            dirtyRef.current = d;
          }}
          onReload={reload}
        />
      )}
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

interface CommunMeta {
  proprietaire: string;
  files: HebergementCommun["files"];
}

function DossierEditor({
  brmEventId,
  initial,
  initialEquipe,
  teamEnabled,
  event,
  agenda,
  api,
  expanded,
  setExpanded,
  onDirtyChange,
  onReload,
}: {
  brmEventId: string;
  initial: Dossier | null;
  initialEquipe: Equipe | null;
  teamEnabled: boolean;
  event?: EventInfo;
  agenda: CatalogEvent | null;
  api: Api;
  expanded: Record<string, boolean>;
  setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  onDirtyChange: (dirty: boolean) => void;
  onReload: () => Promise<void>;
}) {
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
      org: toOrgForm(initialEquipe?.organisation),
      communs: (initialEquipe?.hebergements ?? []).map(toForm),
    }),
    [initial, initialEquipe],
  );
  const [insc, setInsc] = useState<Inscription>(start.insc);
  const [logements, setLogements] = useState<LogementForm[]>(start.logements);
  // Dernier état connu du serveur, pour savoir s'il reste des modifications à enregistrer.
  const [saved, setSaved] = useState(start);
  const [org, setOrg] = useState<OrgForm>(start.org);
  const [communs, setCommuns] = useState<LogementForm[]>(start.communs);
  const [communMeta, setCommunMeta] = useState<Record<string, CommunMeta>>(() =>
    Object.fromEntries((initialEquipe?.hebergements ?? []).map((h) => [h.id, { proprietaire: h.proprietaire, files: h.files }])),
  );
  const [team, setTeam] = useState<{ membres: EquipeMembre[]; modifiePar: string | null; modifieLe: string | null } | null>(
    initialEquipe ? { membres: initialEquipe.membres, modifiePar: initialEquipe.modifiePar, modifieLe: initialEquipe.modifieLe } : null,
  );
  // Dépliés par défaut : les logements à compléter (l'état est gardé si la page se recharge).
  useEffect(() => {
    setExpanded((prev) => {
      const next = { ...prev };
      for (const l of [...start.logements, ...start.communs]) if (!(l.id in next)) next[l.id] = !isComplete(l);
      return next;
    });
  }, [start, setExpanded]);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const savedById = (list: LogementForm[]) => new Map(list.map((l) => [l.id, l]));
  const orgPatch = Object.fromEntries(Object.entries(org).filter(([k, v]) => saved.org[k as keyof OrgForm] !== v)) as Partial<OrgForm>;
  const dirty =
    JSON.stringify(insc) !== JSON.stringify(saved.insc) ||
    logements.length !== saved.logements.length ||
    logements.some((l, i) => saved.logements[i]?.id !== l.id || !sameLogement(l, saved.logements[i])) ||
    (team !== null && Object.keys(orgPatch).length > 0) ||
    communs.some((c) => !sameLogement(c, savedById(saved.communs).get(c.id)));
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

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
        // Seuls les champs modifiés partent : on n'écrase pas ce qu'un coéquipier a saisi entre-temps.
        const base = savedById(saved.logements);
        await save({
          inscriptionStatut: insc.statut,
          inscriptionLien: insc.lien,
          inscriptionNumero: insc.numero,
          inscriptionNotes: insc.notes,
          hebergements: logements.map((l) => ({ id: l.id, ...diffLogement(l, base.get(l.id)) })),
        });
        setSaved((prev) => ({ ...prev, insc, logements }));

        if (team && Object.keys(orgPatch).length > 0) {
          const e = await saveOrganisation(brmEventId, orgPatch);
          setTeam((t) => (t ? { ...t, modifiePar: e.modifiePar, modifieLe: e.modifieLe } : t));
          setSaved((prev) => ({ ...prev, org }));
        }

        const baseCommuns = savedById(saved.communs);
        for (const c of communs) {
          if (sameLogement(c, baseCommuns.get(c.id))) continue;
          await saveHebergementCommun(brmEventId, c.id, diffLogement(c, baseCommuns.get(c.id)));
        }
        setSaved((prev) => ({ ...prev, communs }));
        setToast({ ok: true, text: team ? "Dossier enregistré — l'équipe voit la mise à jour" : "Dossier enregistré" });
      } catch (err) {
        setToast({ ok: false, text: saveErrorMessage(err) });
      } finally {
        setBusy(false);
      }
    },
    [busy, insc, logements, save, saved, team, org, orgPatch, communs, brmEventId],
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
      setToast({ ok: true, text: `${name} supprimé` });
      document.getElementById("dz-heb")?.focus();
    } catch {
      setToast({ ok: false, text: "Suppression impossible, réessaie." });
    }
  }

  async function togglePartage(lid: string, partage: boolean) {
    try {
      await setHebergementPartage(brmEventId, lid, partage);
      const flag = (list: LogementForm[]) => list.map((x) => (x.id === lid ? { ...x, partage } : x));
      setLogements(flag);
      setSaved((prev) => ({ ...prev, logements: flag(prev.logements) }));
    } catch {
      setToast({ ok: false, text: "Partage impossible, réessaie." });
    }
  }

  async function handleInvite(userId: string) {
    const e = await inviter(brmEventId, userId);
    if (!team) {
      const o = toOrgForm(e.organisation);
      setOrg(o);
      setSaved((prev) => ({ ...prev, org: o }));
    }
    setTeam({ membres: e.membres, modifiePar: e.modifiePar, modifieLe: e.modifieLe });
  }

  async function handleLeave() {
    const warn = dirty ? "\n\nTes modifications non enregistrées seront perdues." : "";
    if (!confirm(`Quitter l'équipe ? Tes logements communs redeviendront privés et tu ne verras plus ceux des autres.${warn}`)) return;
    try {
      await quitterEquipe(brmEventId);
      await onReload();
    } catch {
      setToast({ ok: false, text: "Impossible de quitter l'équipe, réessaie." });
    }
  }

  const patchCommun = (cid: string) => (patch: Partial<LogementForm>) =>
    setCommuns((prev) => prev.map((x) => (x.id === cid ? { ...x, ...patch } : x)));

  async function uploadCommun(cid: string, file: File) {
    const f = await uploadDossierFile(brmEventId, "hebergement", file, cid);
    setCommunMeta((prev) => ({ ...prev, [cid]: { ...prev[cid], files: [{ ...f, canDelete: true }, ...prev[cid].files] } }));
  }

  async function removeCommunFile(cid: string, fileId: string) {
    await deleteDossierFile(brmEventId, fileId);
    setCommunMeta((prev) => ({ ...prev, [cid]: { ...prev[cid], files: prev[cid].files.filter((f) => f.id !== fileId) } }));
  }

  const teamNames = team ? team.membres.filter((m) => !m.moi).map((m) => m.prenom) : null;

  const patchLogement = (lid: string) => (patch: Partial<LogementForm>) =>
    setLogements((prev) => prev.map((x) => (x.id === lid ? { ...x, ...patch } : x)));

  // Pièces d'un logement ; une ancienne pièce sans logement précis va au premier.
  const filesOf = (lid: string, index: number): DossierFile[] =>
    files.filter((f) => f.kind === "hebergement" && (f.hebergementId === lid || (index === 0 && !f.hebergementId)));
  const otherFiles = files.filter((f) => f.kind === "autre" || (f.kind === "hebergement" && f.hebergementId && !logements.some((l) => l.id === f.hebergementId)));
  const inscFiles = files.filter((f) => f.kind === "inscription");

  const allLogements = [...logements, ...communs];
  const completeCount = allLogements.filter(isComplete).length;
  const statut = STATUTS.find((s) => s.value === insc.statut)!;
  const steps = [
    { label: "Inscription", done: insc.statut === "inscrit" || insc.statut === "confirme", detail: statut.label },
    {
      label: "Hébergement",
      done: allLogements.length > 0 && completeCount === allLogements.length,
      detail: allLogements.length ? `${completeCount}/${allLogements.length} complet${completeCount > 1 ? "s" : ""}` : "Aucun",
    },
    { label: "Documents", done: files.length > 0, detail: files.length ? `${files.length} pièce${files.length > 1 ? "s" : ""}` : "Aucun" },
  ];
  const progress = steps.filter((s) => s.done).length;
  const j = event ? daysUntil(event.date) : null;
  const titre = (l: LogementForm, i: number) => l.libelle.trim() || `Logement ${i + 1}`;
  const sharedTitles: string[] = [];
  const privateTitles: string[] = [];
  const usedEtapes = new Set(allLogements.map((l) => l.libelle));
  // Ordre chronologique d'après les dates ENREGISTRÉES (rien ne saute pendant la saisie) ;
  // sans date : à la fin, dans l'ordre d'ajout.
  const savedArrivee = new Map([...saved.logements, ...saved.communs].map((x) => [x.id, x.arrivee]));
  const ordered = [...logements.map((l) => ({ l, commun: false })), ...communs.map((l) => ({ l, commun: true }))]
    .map((x, n) => ({ ...x, n, k: savedArrivee.get(x.l.id) || "~" }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.n - b.n));
  ordered.forEach(({ l, commun }, i) => (commun || l.partage ? sharedTitles : privateTitles).push(titre(l, i)));

  return (
    <form onSubmit={handleSave} className="dz-form">
      <header className="dz-hero">
        <div className="dz-hero-main">
          <div className="dz-eyebrow">Mon dossier</div>
          <h2 className="dz-title">
            {event ? event.lieu : "BRM"}
            {event && (
              <span className={`gb-dist gb-dist-${event.distance}`}>
                {event.distance}
                <small>km</small>
              </span>
            )}
          </h2>
          {event && (
            <p className="dz-meta">
              <span className="dz-date">{formatLong(event.date)}</span>
              {j !== null && j >= 0 && <span className="dz-j">J-{j}</span>}
              {event.detail && <span className="dz-muted">{event.detail}</span>}
            </p>
          )}
          {agenda && (agenda.myStatus === "inscrit" || saved.insc.statut === "inscrit" || saved.insc.statut === "confirme") && daysUntil(agenda.date) >= 0 && <AgendaMenu event={agenda} />}
          {team && teamNames ? (
            <div className="dz-whosees" aria-label="Qui voit quoi">
              <div className="is-shared">
                <span className="dz-whosees-title">
                  <Users size={13} aria-hidden="true" /> Partagé avec {joinNames(teamNames)}
                </span>
                <span>{["Organisation", ...sharedTitles].join(" · ")}</span>
              </div>
              <div className="is-private">
                <span className="dz-whosees-title">
                  <Lock size={13} aria-hidden="true" /> Privé, visible de toi seul
                </span>
                <span>{["Inscription", ...privateTitles, "Autres documents"].join(" · ")}</span>
              </div>
            </div>
          ) : null}
          <p className="dz-private">
            <Lock size={13} aria-hidden="true" />
            {team
              ? "N'y mets ni carte bancaire, ni pièce d'identité, ni mot de passe."
              : "Privé — visible de toi seul. Ni carte bancaire, ni pièce d'identité, ni mot de passe."}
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

      {teamEnabled && (
        <EquipeCard
          brmEventId={brmEventId}
          membres={team?.membres ?? null}
          org={org}
          modifiePar={team?.modifiePar ?? null}
          modifieLe={team?.modifieLe ?? null}
          onOrgChange={(patch) => setOrg((o) => ({ ...o, ...patch }))}
          onInvite={handleInvite}
          onLeave={handleLeave}
        />
      )}

      {/* Inscription */}
      <section className="dz-card" aria-labelledby="dz-insc">
        <div className="dz-card-head">
          <span className="dz-card-icon">
            <Ticket size={18} aria-hidden="true" />
          </span>
          <h2 id="dz-insc">Inscription</h2>
          {teamNames && <Visibility shared={false} names={teamNames} />}
        </div>
        <div
          className="dz-segment"
          role="radiogroup"
          aria-label="Statut de l'inscription"
          onKeyDown={(e) => {
            const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
            if (!step) return;
            e.preventDefault();
            const i = (STATUTS.findIndex((s) => s.value === insc.statut) + step + STATUTS.length) % STATUTS.length;
            setInsc({ ...insc, statut: STATUTS[i].value });
            (e.currentTarget.children[i] as HTMLElement).focus();
          }}
        >
          {STATUTS.map((s) => (
            <button
              key={s.value}
              type="button"
              role="radio"
              aria-checked={insc.statut === s.value}
              tabIndex={insc.statut === s.value ? 0 : -1}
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
          <h2 id="dz-heb" tabIndex={-1} style={{ outline: "none" }}>Hébergements</h2>
          {allLogements.length > 0 && <span className="dz-count">{allLogements.length}</span>}
        </div>
        <p className="dz-help">
          {conseilHebergement(event?.distance)}
          {teamNames && ` Chaque logement reste privé tant que tu ne le partages pas avec ${joinNames(teamNames)}.`}
        </p>

        {allLogements.length === 0 && <div className="dz-empty">Aucun hébergement pour l'instant.</div>}

        <div className="dz-lodgings">
          {ordered.map(({ l, commun }, i) =>
            commun ? (
              <LogementCard
                key={l.id}
                index={i}
                count={allLogements.length}
                value={l}
                expanded={!!expanded[l.id]}
                brmEventId={brmEventId}
                files={communMeta[l.id]?.files ?? []}
                onChange={patchCommun(l.id)}
                onToggle={() => setExpanded((p) => ({ ...p, [l.id]: !p[l.id] }))}
                onMove={() => undefined}
                onDelete={() => undefined}
                onUpload={(f) => uploadCommun(l.id, f)}
                onRemoveFile={(fid) => removeCommunFile(l.id, fid)}
                owner={communMeta[l.id]?.proprietaire || "un coéquipier"}
                canRemoveFile={(f) => !!(f as { canDelete?: boolean }).canDelete}
              />
            ) : (
              <LogementCard
                key={l.id}
                index={i}
                count={allLogements.length}
                value={l}
                expanded={!!expanded[l.id]}
                brmEventId={brmEventId}
                files={filesOf(l.id, logements.indexOf(l))}
                onChange={patchLogement(l.id)}
                onToggle={() => setExpanded((p) => ({ ...p, [l.id]: !p[l.id] }))}
                onMove={() => undefined}
                onDelete={() => handleDelete(l, i)}
                onUpload={(f) => upload("hebergement", f, l.id)}
                onRemoveFile={remove}
                teamNames={teamNames}
                onTogglePartage={(v) => togglePartage(l.id, v)}
              />
            ),
          )}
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
          {teamNames && <Visibility shared={false} names={teamNames} />}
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
