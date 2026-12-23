import { useState } from "react";
import { ChevronDown, ExternalLink, MapPin, Navigation, Search, Trash2, Users } from "lucide-react";
import { analyseDossierFile, searchHebergement, type BookingSuggestions, type DossierFile, type PlaceSuggestion } from "../../api/brmDossier";
import { Pieces } from "./Pieces";
import { Visibility } from "./Visibility";
import {
  ETAPES,
  joinNames,
  SUGGESTION_FIELDS,
  analyseErrorMessage,
  formatDay,
  isComplete,
  isHttpUrl,
  nights,
  searchErrorMessage,
  type LogementForm,
} from "./utils";

interface Proposal {
  fileName: string;
  values: BookingSuggestions;
  checked: Partial<Record<keyof BookingSuggestions, boolean>>;
  ocr: boolean;
}

export function LogementCard({
  index,
  count,
  value,
  expanded,
  brmEventId,
  files,
  onChange,
  onToggle,
  onMove,
  onDelete,
  onUpload,
  onRemoveFile,
  owner,
  teamNames,
  onTogglePartage,
  canRemoveFile,
}: {
  index: number;
  count: number;
  value: LogementForm;
  expanded: boolean;
  brmEventId: string;
  files: DossierFile[];
  onChange: (patch: Partial<LogementForm>) => void;
  onToggle: () => void;
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
  onUpload: (file: File) => Promise<void>;
  onRemoveFile: (fileId: string) => Promise<void>;
  // Logement commun d'un coéquipier : son prénom (ni déplacement, ni suppression ici).
  owner?: string;
  // Équipe du brevet (hors soi) : permet de rendre SON logement commun.
  teamNames?: string[] | null;
  onTogglePartage?: (partage: boolean) => Promise<void>;
  canRemoveFile?: (file: DossierFile) => boolean;
}) {
  const l = value;
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchMsg, setSearchMsg] = useState<string | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [analyseMsg, setAnalyseMsg] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const canManage = !owner;

  const set = (k: keyof LogementForm) => (e: { target: { value: string } }) => onChange({ [k]: e.target.value });
  const title = l.libelle.trim() || `Logement ${index + 1}`;
  const n = nights(l.arrivee, l.depart);
  const complete = isComplete(l);
  const id = (k: string) => `lg-${l.id}-${k}`;

  async function handleSearch() {
    setSearching(true);
    setSearchMsg(null);
    setSuggestions(null);
    try {
      const found = await searchHebergement(brmEventId, l.nom.trim());
      setSuggestions(found);
      if (found.length === 0) setSearchMsg("Aucun résultat — saisis l'adresse à la main.");
    } catch (err) {
      setSearchMsg(searchErrorMessage(err));
    } finally {
      setSearching(false);
    }
  }

  function pick(s: PlaceSuggestion) {
    onChange({ adresse: s.adresse, lat: s.lat, lon: s.lon });
    setSuggestions(null);
    setSearchMsg("Adresse renseignée — vérifie-la avant d'enregistrer.");
  }

  async function handleAnalyse(file: DossierFile) {
    setAnalyseMsg(null);
    setProposal(null);
    try {
      const { suggestions: found, textFound, ocr } = await analyseDossierFile(brmEventId, file.id);
      const keys = SUGGESTION_FIELDS.filter((s) => found[s.key]);
      if (keys.length === 0) {
        setAnalyseMsg(textFound ? "Rien de reconnu dans ce document. Saisis les informations à la main." : "Aucun texte lisible dans ce document.");
        return;
      }
      // Cochés d'office : les champs encore vides. Un champ rempli n'est remplacé que si tu le coches.
      const checked: Proposal["checked"] = {};
      for (const s of keys) checked[s.key] = !String(l[s.field] ?? "").trim();
      setProposal({ fileName: file.fileName, values: found, checked, ocr });
    } catch (err) {
      setAnalyseMsg(analyseErrorMessage(err));
    }
  }

  function applyProposal() {
    if (!proposal) return;
    const patch: Partial<LogementForm> = {};
    for (const s of SUGGESTION_FIELDS) {
      const v = proposal.values[s.key];
      if (v && proposal.checked[s.key]) (patch as Record<string, string>)[s.field] = v;
    }
    if (patch.adresse !== undefined) Object.assign(patch, { lat: null, lon: null }); // nouvelle adresse : coordonnées inconnues
    onChange(patch);
    setProposal(null);
    setAnalyseMsg("Valeurs reprises — relis-les puis enregistre.");
  }

  return (
    <article className={`dz-lodging${expanded ? " is-open" : ""}${owner || (teamNames && l.partage) ? " is-shared" : ""}`} aria-labelledby={id("title")}>
      <header className="dz-lodging-head">
        <span className="dz-num" aria-hidden="true">
          {index + 1}
        </span>
        <button type="button" className="dz-lodging-toggle" onClick={onToggle} aria-expanded={expanded} aria-controls={id("body")}>
          <span className="dz-lodging-title" id={id("title")}>
            {title}
          </span>
          <span className="dz-lodging-sub">
            {l.nom.trim() || "Hébergement à choisir"}
            {l.arrivee && (
              <>
                {" · "}
                {formatDay(l.arrivee)}
                {l.depart && l.depart !== l.arrivee ? ` → ${formatDay(l.depart)}` : ""}
                {n ? ` · ${n} nuit${n > 1 ? "s" : ""}` : ""}
              </>
            )}
          </span>
        </button>
        {(owner || teamNames) && <Visibility shared={l.partage} names={teamNames ?? []} by={owner} />}
        <span className={`dz-pill ${complete ? "is-ok" : "is-todo"}`}>{complete ? "Complet" : "À compléter"}</span>
        <span className="dz-lodging-tools">
          {canManage && (
          <button type="button" className="dz-icon-btn is-danger" onClick={onDelete} aria-label={`Supprimer ${title}`} title="Supprimer ce logement">
            <Trash2 size={16} aria-hidden="true" />
          </button>
          )}
          <button type="button" className="dz-icon-btn" onClick={onToggle} aria-label={`${expanded ? "Replier" : "Déplier"} ${title}`} aria-expanded={expanded}>
            <ChevronDown size={18} aria-hidden="true" className="dz-chevron" />
          </button>
        </span>
      </header>

      {!expanded && (l.adresse || l.ref || files.length > 0) && (
        <div className="dz-lodging-summary">
          {l.adresse && (
            <span>
              <MapPin size={14} aria-hidden="true" /> {l.adresse}
            </span>
          )}
          {l.ref && <span>Réf. {l.ref}</span>}
          {files.length > 0 && <span>{files.length} pièce{files.length > 1 ? "s" : ""}</span>}
          <QuickLinks l={l} />
        </div>
      )}

      {expanded && (
        <div className="dz-lodging-body" id={id("body")}>
          {owner && (
            <p className="dz-shared-note">
              <Users size={14} aria-hidden="true" /> Logement partagé par {owner}. Ce que tu modifies ici et les documents que tu ajoutes sont
              visibles par toute l'équipe.
            </p>
          )}
          {canManage && teamNames && onTogglePartage && (
            <label className="dz-switch">
              <input
                type="checkbox"
                role="switch"
                checked={l.partage}
                disabled={sharing}
                onChange={async (e) => {
                  setSharing(true);
                  try {
                    await onTogglePartage(e.target.checked);
                  } finally {
                    setSharing(false);
                  }
                }}
              />
              <span className="dz-switch-track" aria-hidden="true" />
              <span>
                <strong>Partager ce logement avec {joinNames(teamNames)}</strong>
                <small>
                  {l.partage
                    ? `Partagé : ${joinNames(teamNames)} le voit, peut le modifier et voit ses documents.`
                    : `Privé : toi seul le vois. Active pour que ${joinNames(teamNames)} n'ait pas à le ressaisir.`}
                </small>
              </span>
            </label>
          )}
          <div className="dz-field">
            <label htmlFor={id("libelle")}>Étape</label>
            <input id={id("libelle")} type="text" maxLength={60} placeholder={`Logement ${index + 1}`} value={l.libelle} onChange={set("libelle")} />
            <div className="dz-chips" role="group" aria-label="Étapes courantes">
              {ETAPES.map((e) => (
                <button key={e} type="button" className={`dz-chip${l.libelle === e ? " is-on" : ""}`} onClick={() => onChange({ libelle: e })}>
                  {e}
                </button>
              ))}
            </div>
          </div>

          <div className="dz-field">
            <label htmlFor={id("nom")}>Nom de l'hébergement</label>
            <div className="dz-inline">
              <input id={id("nom")} type="text" maxLength={120} placeholder="Hôtel, gîte, chambre d'hôtes…" value={l.nom} onChange={set("nom")} />
              <button type="button" className="dz-btn" onClick={handleSearch} disabled={searching || l.nom.trim().length < 3}>
                <Search size={15} aria-hidden="true" />
                {searching ? "Recherche…" : "Trouver l'adresse"}
              </button>
            </div>
            {searchMsg && (
              <p role="status" className="dz-help">
                {searchMsg}
              </p>
            )}
            {suggestions && suggestions.length > 0 && (
              <ul className="dz-suggest" aria-label="Adresses trouvées">
                {suggestions.map((s) => (
                  <li key={`${s.lat},${s.lon},${s.adresse}`}>
                    <button type="button" onClick={() => pick(s)}>
                      <MapPin size={15} aria-hidden="true" />
                      <span>
                        <strong>{s.adresse}</strong>
                        <small>{s.label}</small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="dz-field">
            <label htmlFor={id("adresse")}>Adresse</label>
            <input
              id={id("adresse")}
              type="text"
              maxLength={300}
              value={l.adresse}
              onChange={(e) => onChange({ adresse: e.target.value, lat: null, lon: null })}
            />
            <QuickLinks l={l} />
          </div>

          <div className="dz-grid">
            <div className="dz-field">
              <label htmlFor={id("arrivee")}>Arrivée</label>
              <input id={id("arrivee")} type="date" value={l.arrivee} onChange={set("arrivee")} />
            </div>
            <div className="dz-field">
              <label htmlFor={id("depart")}>Départ</label>
              <input id={id("depart")} type="date" value={l.depart} min={l.arrivee || undefined} onChange={set("depart")} />
              {l.arrivee && l.depart && l.depart < l.arrivee && <p className="dz-error" role="alert">Le départ est avant l'arrivée.</p>}
            </div>
            <div className="dz-field">
              <label htmlFor={id("ref")}>N° de réservation</label>
              <input id={id("ref")} type="text" maxLength={60} value={l.ref} onChange={set("ref")} />
            </div>
            <div className="dz-field">
              <label htmlFor={id("lien")}>Lien de la réservation</label>
              <input id={id("lien")} type="url" inputMode="url" placeholder="https://…" value={l.lien} onChange={set("lien")} />
            </div>
          </div>

          <div className="dz-field">
            <label htmlFor={id("annulation")}>Conditions d'annulation</label>
            <input id={id("annulation")} type="text" maxLength={500} placeholder="Ex. gratuite jusqu'au 2 avril" value={l.annulation} onChange={set("annulation")} />
          </div>
          <div className="dz-field">
            <label htmlFor={id("notes")}>Notes</label>
            <textarea id={id("notes")} rows={2} maxLength={2000} placeholder="Arrivée tardive, code d'accès, garage vélo, contact…" value={l.notes} onChange={set("notes")} />
          </div>

          <div className="dz-field">
            <span className="dz-label">Confirmation et documents</span>
            <Pieces
              brmEventId={brmEventId}
              files={files}
              label={owner || (teamNames && l.partage) ? "Ajouter la confirmation (visible par l'équipe)" : "Ajouter la confirmation"}
              onUpload={onUpload}
              onRemove={onRemoveFile}
              onAnalyse={handleAnalyse}
              canRemove={canRemoveFile}
            />
            {analyseMsg && (
              <p role="status" className="dz-help">
                {analyseMsg}
              </p>
            )}
            {proposal && (
              <div className="dz-proposal" role="group" aria-label="Informations trouvées dans le document">
                <div className="dz-proposal-title">Trouvé dans « {proposal.fileName} »</div>
                {proposal.ocr && <p className="dz-help">Lu par reconnaissance de caractères : vérifie chaque valeur (un 0 peut passer pour un O).</p>}
                {SUGGESTION_FIELDS.filter((s) => proposal.values[s.key]).map((s) => {
                  const current = String(l[s.field] ?? "").trim();
                  return (
                    <label key={s.key} className="dz-check">
                      <input
                        type="checkbox"
                        checked={!!proposal.checked[s.key]}
                        onChange={(e) => setProposal({ ...proposal, checked: { ...proposal.checked, [s.key]: e.target.checked } })}
                      />
                      <span>
                        <strong>{s.label}</strong> : {proposal.values[s.key]}
                        {current && current !== proposal.values[s.key] && <small>Remplacerait : {current}</small>}
                      </span>
                    </label>
                  );
                })}
                <div className="dz-actions">
                  <button type="button" className="dz-btn is-primary" onClick={applyProposal}>
                    Reprendre dans ce logement
                  </button>
                  <button type="button" className="dz-btn" onClick={() => setProposal(null)}>
                    Ignorer
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

function QuickLinks({ l }: { l: LogementForm }) {
  const hasCoords = l.lat != null && l.lon != null;
  const lien = isHttpUrl(l.lien) ? l.lien.trim() : null;
  if (!hasCoords && !lien) return null;
  return (
    <span className="dz-links">
      {hasCoords && (
        <>
          <a href={`https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lon}`} target="_blank" rel="noopener noreferrer">
            <Navigation size={13} aria-hidden="true" /> Itinéraire
          </a>
          <a href={`https://www.openstreetmap.org/?mlat=${l.lat}&mlon=${l.lon}#map=17/${l.lat}/${l.lon}`} target="_blank" rel="noopener noreferrer">
            <MapPin size={13} aria-hidden="true" /> Carte
          </a>
        </>
      )}
      {lien && (
        <a href={lien} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={13} aria-hidden="true" /> Réservation
        </a>
      )}
    </span>
  );
}
