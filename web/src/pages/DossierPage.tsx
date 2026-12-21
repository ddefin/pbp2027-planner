import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { useBrmDossier } from "../hooks/useBrmDossier";
import { useBrmEvents } from "../hooks/useBrmEvents";
import { analyseDossierFile, type BookingSuggestions, dossierFileUrl, searchHebergement, type PlaceSuggestion, type Dossier, type DossierFile, type DossierFileKind, type DossierInput, type DossierStatut } from "../api/brmDossier";
import { ApiError } from "../api/auth";
import { listCatalog, type CatalogEvent } from "../api/brmCatalog";

const STATUTS: { value: DossierStatut; label: string }[] = [
  { value: "a-faire", label: "À faire" },
  { value: "en-cours", label: "En cours" },
  { value: "inscrit", label: "Inscrit" },
  { value: "confirme", label: "Confirmé" },
];

const inputStyle = {
  width: "100%",
  boxSizing: "border-box" as const,
  background: "var(--panel)",
  border: "1px solid var(--line)",
  borderRadius: 8,
  padding: "9px 11px",
  color: "var(--fg)",
  fontFamily: "inherit",
  fontSize: 16, // 16 px : évite le zoom automatique de Safari sur iPhone
};

const labelStyle = { display: "block", fontSize: 13, marginBottom: 10 } as const;

function uploadErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.message === "file_too_large") return "Fichier trop gros (10 Mo maximum).";
    if (e.message === "invalid_file_type") return "Format non accepté : PDF, JPEG, PNG, WebP ou HEIC uniquement.";
    if (e.message === "too_many_files") return "Trop de pièces dans ce dossier (20 maximum).";
  }
  return "Échec de l'envoi du fichier.";
}

function searchErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "rate_limited") return "Trop de recherches d'affilée, réessaie dans quelques minutes.";
    if (e.code === "invalid_query") return "Saisis au moins 3 caractères pour le nom de l'hébergement.";
  }
  return "Recherche indisponible pour le moment — saisis l'adresse à la main.";
}

const SUGGESTION_LABELS: Record<keyof BookingSuggestions, string> = {
  hebergementNom: "Nom",
  hebergementAdresse: "Adresse",
  hebergementArrivee: "Arrivée",
  hebergementDepart: "Départ",
  hebergementRef: "Référence",
  hebergementAnnulation: "Annulation",
};
const SUGGESTION_ORDER = Object.keys(SUGGESTION_LABELS) as (keyof BookingSuggestions)[];

function analyseErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "rate_limited") return "Trop de lectures d'affilée, réessaie dans quelques minutes.";
    if (e.code === "pdf_unreadable") return "Ce document n'a pas pu être lu. Saisis les informations à la main.";
    if (e.code === "ocr_unavailable") return "La lecture des scans n'est pas installée sur le serveur. Saisis les informations à la main.";
    if (e.code === "unsupported_type") return "Ce format d'image n'est pas lisible (HEIC). Fais une capture d'écran ou un export en JPEG/PNG.";
  }
  return "Lecture impossible pour le moment — saisis les informations à la main.";
}

function saveErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.message === "invalid_dates") return "La date de départ est avant la date d'arrivée.";
    if (e.message === "invalid_input") return "Un champ est invalide — vérifie les liens (ils doivent commencer par https://) et les dates.";
  }
  return "Enregistrement impossible, réessaie.";
}

export function DossierPage() {
  const { brmEventId } = useParams<{ brmEventId: string }>();
  const id = brmEventId ?? "";
  const { dossier, files, loading, error, save, upload, remove } = useBrmDossier(id);
  const brm = useBrmEvents();
  // Clé « cat-<id> » : BRM du calendrier ; sinon BRM perso du tableau de bord.
  const catalogId = /^cat-([0-9a-f]{16})$/.exec(id)?.[1] ?? null;
  const [catalogEvent, setCatalogEvent] = useState<CatalogEvent | null>(null);
  useEffect(() => {
    if (!catalogId) return;
    let cancelled = false;
    listCatalog()
      .then((r) => !cancelled && setCatalogEvent(r.events.find((e) => e.id === catalogId) ?? null))
      .catch(() => undefined); // le titre est facultatif : le dossier reste utilisable sans
    return () => {
      cancelled = true;
    };
  }, [catalogId]);
  const personal = catalogId ? undefined : brm.events?.find((e) => e.id === id);
  const event = catalogEvent
    ? { distance: catalogEvent.distance, lieu: catalogEvent.ville, date: catalogEvent.date }
    : personal
      ? { distance: personal.distance, lieu: personal.lieu, date: personal.date }
      : undefined;

  return (
    <div className="wrap-wide">
      <div style={{ marginBottom: 16 }}>
        <Link to={catalogId ? "/calendrier" : "/"} className="hint" style={{ textDecoration: "underline" }}>
          {catalogId ? "← Retour au calendrier" : "← Retour au tableau de bord"}
        </Link>
      </div>

      <section className="panel">
        <h2>Mon dossier {event ? `— BRM ${event.distance} km, ${event.lieu}` : ""}</h2>
        {event && <p className="hint" style={{ marginTop: 6 }}>{event.date.slice(0, 10)}</p>}
        <p className="hint">
          Privé : visible de toi seul(e). N'y mets ni numéro de carte bancaire, ni pièce d'identité, ni mot de passe.
        </p>
        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}
        {loading && <p className="hint">Chargement…</p>}

        {!loading && !error && dossier !== undefined && (
          <DossierForm key={id} brmEventId={id} initial={dossier} files={files} onSave={save} onUpload={upload} onRemove={remove} />
        )}
      </section>
    </div>
  );
}

function DossierForm({
  brmEventId,
  initial,
  files,
  onSave,
  onUpload,
  onRemove,
}: {
  brmEventId: string;
  initial: Dossier | null;
  files: DossierFile[];
  onSave: (input: DossierInput) => Promise<void>;
  onUpload: (kind: DossierFileKind, file: File) => Promise<void>;
  onRemove: (fileId: string) => Promise<void>;
}) {
  // Valeurs lues une seule fois : ajouter une pièce ne doit jamais écraser ce qui est en cours de saisie.
  const [f, setF] = useState({
    inscriptionStatut: (initial?.inscriptionStatut ?? "a-faire") as DossierStatut,
    inscriptionLien: initial?.inscriptionLien ?? "",
    inscriptionNumero: initial?.inscriptionNumero ?? "",
    inscriptionNotes: initial?.inscriptionNotes ?? "",
    hebergementNom: initial?.hebergementNom ?? "",
    hebergementAdresse: initial?.hebergementAdresse ?? "",
    hebergementArrivee: initial?.hebergementArrivee ?? "",
    hebergementDepart: initial?.hebergementDepart ?? "",
    hebergementLien: initial?.hebergementLien ?? "",
    hebergementRef: initial?.hebergementRef ?? "",
    hebergementAnnulation: initial?.hebergementAnnulation ?? "",
    hebergementNotes: initial?.hebergementNotes ?? "",
  });
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(
    initial?.hebergementLat != null && initial?.hebergementLon != null ? { lat: initial.hebergementLat, lon: initial.hebergementLon } : null,
  );
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchMsg, setSearchMsg] = useState<string | null>(null);
  const [proposal, setProposal] = useState<{ fileName: string; values: BookingSuggestions; checked: Record<string, boolean>; ocr: boolean } | null>(null);
  const [analyseMsg, setAnalyseMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((prev) => ({ ...prev, [k]: e.target.value }));

  async function handleAnalyse(file: DossierFile) {
    setAnalyseMsg(null);
    setProposal(null);
    try {
      const { suggestions, textFound, ocr } = await analyseDossierFile(brmEventId, file.id);
      const keys = SUGGESTION_ORDER.filter((k) => suggestions[k]);
      if (keys.length === 0) {
        setAnalyseMsg(
          textFound
            ? "Rien de reconnu dans ce PDF. Saisis les informations à la main."
            : "Aucun texte lisible dans ce document. Saisis les informations à la main.",
        );
        return;
      }
      // Par défaut on coche les champs vides ; ceux déjà remplis ne sont écrasés que si tu le décides.
      const checked: Record<string, boolean> = {};
      for (const k of keys) checked[k] = !String(f[k] ?? "").trim();
      setProposal({ fileName: file.fileName, values: suggestions, checked, ocr });
    } catch (err) {
      setAnalyseMsg(analyseErrorMessage(err));
    }
  }

  function applyProposal() {
    if (!proposal) return;
    setF((prev) => {
      const next = { ...prev };
      for (const k of SUGGESTION_ORDER) {
        const v = proposal.values[k];
        if (v && proposal.checked[k]) next[k] = v;
      }
      return next;
    });
    // Une adresse remplacée à la main ou par lecture du PDF n'a plus de coordonnées connues.
    if (proposal.values.hebergementAdresse && proposal.checked.hebergementAdresse) setCoords(null);
    setProposal(null);
    setAnalyseMsg("Valeurs reprises dans le formulaire. Relis-les puis enregistre.");
  }

  async function handleSearch() {
    setSearching(true);
    setSearchMsg(null);
    setSuggestions(null);
    try {
      const found = await searchHebergement(brmEventId, f.hebergementNom.trim());
      setSuggestions(found);
      if (found.length === 0) setSearchMsg("Aucun résultat — saisis l'adresse à la main.");
    } catch (err) {
      setSearchMsg(searchErrorMessage(err));
    } finally {
      setSearching(false);
    }
  }

  function pick(s: PlaceSuggestion) {
    setF((prev) => ({ ...prev, hebergementAdresse: s.adresse }));
    setCoords({ lat: s.lat, lon: s.lon });
    setSuggestions(null);
    setSearchMsg("Adresse renseignée. Vérifie-la avant d'enregistrer.");
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await onSave({ ...f, hebergementLat: coords?.lat ?? null, hebergementLon: coords?.lon ?? null });
      setMessage({ ok: true, text: "Dossier enregistré." });
    } catch (err) {
      setMessage({ ok: false, text: saveErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  const filesOf = (kind: DossierFileKind) => files.filter((x) => x.kind === kind);

  return (
    <>
      <form onSubmit={handleSubmit}>
        <fieldset className="panel" style={{ background: "var(--bg)", border: "1px solid var(--line)" }}>
          <legend style={{ fontWeight: 700 }}>Inscription</legend>
          <label style={labelStyle}>
            Statut
            <select value={f.inscriptionStatut} onChange={set("inscriptionStatut")} style={inputStyle}>
              {STATUTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label style={labelStyle}>
            Lien d'inscription
            <input type="url" inputMode="url" placeholder="https://…" value={f.inscriptionLien} onChange={set("inscriptionLien")} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Numéro de dossard ou de confirmation
            <input type="text" maxLength={60} value={f.inscriptionNumero} onChange={set("inscriptionNumero")} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Notes
            <textarea rows={3} maxLength={2000} value={f.inscriptionNotes} onChange={set("inscriptionNotes")} style={inputStyle} />
          </label>
          <Pieces
            title="Pièces d'inscription (confirmation, reçu)"
            kind="inscription"
            brmEventId={brmEventId}
            files={filesOf("inscription")}
            onUpload={onUpload}
            onRemove={onRemove}
          />
        </fieldset>

        <fieldset className="panel" style={{ background: "var(--bg)", border: "1px solid var(--line)", marginTop: 14 }}>
          <legend style={{ fontWeight: 700 }}>Hébergement</legend>
          <label style={labelStyle}>
            Nom de l'hébergement
            <input type="text" maxLength={120} value={f.hebergementNom} onChange={set("hebergementNom")} style={inputStyle} />
          </label>
          <div style={{ marginBottom: 10 }}>
            <button type="button" className="ghost" onClick={handleSearch} disabled={searching || f.hebergementNom.trim().length < 3}>
              {searching ? "Recherche…" : "Trouver l'adresse"}
            </button>
            <span className="hint" style={{ marginLeft: 10 }}>
              Cherche près du lieu du BRM (OpenStreetMap).
            </span>
            {searchMsg && (
              <p role="status" className="hint" style={{ marginTop: 6 }}>
                {searchMsg}
              </p>
            )}
            {suggestions && suggestions.length > 0 && (
              <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0" }} aria-label="Adresses trouvées">
                {suggestions.map((s) => (
                  <li key={`${s.lat},${s.lon},${s.adresse}`} style={{ marginBottom: 6 }}>
                    <button type="button" className="ghost" onClick={() => pick(s)} style={{ width: "100%", textAlign: "left" }}>
                      <strong>{s.adresse}</strong>
                      <span className="hint" style={{ display: "block" }}>
                        {s.label}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <label style={labelStyle}>
            Adresse
            <input
              type="text"
              maxLength={300}
              value={f.hebergementAdresse}
              onChange={(e) => {
                set("hebergementAdresse")(e);
                setCoords(null); // adresse modifiée à la main : les anciennes coordonnées ne correspondent plus
              }}
              style={inputStyle}
            />
          </label>
          {coords && (
            <p className="hint" style={{ marginTop: -4 }}>
              <a href={`https://www.google.com/maps/dir/?api=1&destination=${coords.lat},${coords.lon}`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline" }}>
                Itinéraire
              </a>
              {" · "}
              <a href={`https://www.openstreetmap.org/?mlat=${coords.lat}&mlon=${coords.lon}#map=17/${coords.lat}/${coords.lon}`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline" }}>
                Voir sur la carte
              </a>
            </p>
          )}
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <label style={{ ...labelStyle, flex: 1, minWidth: 150 }}>
              Arrivée
              <input type="date" value={f.hebergementArrivee} onChange={set("hebergementArrivee")} style={inputStyle} />
            </label>
            <label style={{ ...labelStyle, flex: 1, minWidth: 150 }}>
              Départ
              <input type="date" value={f.hebergementDepart} onChange={set("hebergementDepart")} style={inputStyle} />
            </label>
          </div>
          <label style={labelStyle}>
            Lien de la réservation
            <input type="url" inputMode="url" placeholder="https://…" value={f.hebergementLien} onChange={set("hebergementLien")} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Numéro de réservation
            <input type="text" maxLength={60} value={f.hebergementRef} onChange={set("hebergementRef")} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Conditions d'annulation
            <input type="text" maxLength={500} value={f.hebergementAnnulation} onChange={set("hebergementAnnulation")} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Notes (arrivée tardive, code d'accès, contact…)
            <textarea rows={3} maxLength={2000} value={f.hebergementNotes} onChange={set("hebergementNotes")} style={inputStyle} />
          </label>
          <Pieces
            title="Pièces de réservation (confirmation PDF, capture)"
            kind="hebergement"
            brmEventId={brmEventId}
            files={filesOf("hebergement")}
            onUpload={onUpload}
            onRemove={onRemove}
            onAnalyse={handleAnalyse}
          />
          {analyseMsg && (
            <p role="status" className="hint">
              {analyseMsg}
            </p>
          )}
          {proposal && (
            <div className="panel" role="group" aria-label="Informations trouvées dans le PDF" style={{ marginTop: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Trouvé dans « {proposal.fileName} »</div>
              {proposal.ocr && (
                <p className="hint" style={{ marginTop: 0 }}>
                  Document lu par reconnaissance de caractères : vérifie bien chaque valeur (un 0 peut passer pour un O).
                </p>
              )}
              {SUGGESTION_ORDER.filter((k) => proposal.values[k]).map((k) => (
                <label key={k} style={{ display: "flex", gap: 8, alignItems: "flex-start", marginBottom: 6 }}>
                  <input
                    type="checkbox"
                    checked={!!proposal.checked[k]}
                    onChange={(e) => setProposal({ ...proposal, checked: { ...proposal.checked, [k]: e.target.checked } })}
                    style={{ marginTop: 4 }}
                  />
                  <span>
                    <strong>{SUGGESTION_LABELS[k]}</strong> : {proposal.values[k]}
                    {String(f[k] ?? "").trim() && String(f[k]) !== proposal.values[k] && (
                      <span className="hint" style={{ display: "block" }}>
                        Remplacerait : {String(f[k])}
                      </span>
                    )}
                  </span>
                </label>
              ))}
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <button type="button" className="primary" onClick={applyProposal} style={{ width: "auto", padding: "8px 16px" }}>
                  Reprendre dans le formulaire
                </button>
                <button type="button" className="ghost" onClick={() => setProposal(null)}>
                  Ignorer
                </button>
              </div>
            </div>
          )}
        </fieldset>

        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 14, flexWrap: "wrap" }}>
          <button className="primary" type="submit" disabled={busy} style={{ width: "auto", padding: "10px 20px" }}>
            {busy ? "Enregistrement…" : "Enregistrer le dossier"}
          </button>
          {message && (
            <span role={message.ok ? "status" : "alert"} className="hint" style={message.ok ? undefined : { color: "var(--bad, #c0392b)" }}>
              {message.text}
            </span>
          )}
        </div>
      </form>

      <div className="panel" style={{ background: "var(--bg)", marginTop: 14 }}>
        <Pieces title="Autres pièces" kind="autre" brmEventId={brmEventId} files={filesOf("autre")} onUpload={onUpload} onRemove={onRemove} />
      </div>
    </>
  );
}

function Pieces({
  title,
  kind,
  brmEventId,
  files,
  onUpload,
  onRemove,
  onAnalyse,
}: {
  title: string;
  kind: DossierFileKind;
  brmEventId: string;
  files: DossierFile[];
  onUpload: (kind: DossierFileKind, file: File) => Promise<void>;
  onRemove: (fileId: string) => Promise<void>;
  onAnalyse?: (file: DossierFile) => Promise<void>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files ?? []);
    if (list.length === 0) return;
    setBusy(true);
    setMessage(null);
    try {
      for (const file of list) await onUpload(kind, file);
    } catch (err) {
      setMessage(uploadErrorMessage(err));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function handleRemove(file: DossierFile) {
    if (!confirm(`Supprimer « ${file.fileName} » ? Cette action est définitive.`)) return;
    setBusy(true);
    setMessage(null);
    try {
      await onRemove(file.id);
    } catch {
      setMessage("Suppression impossible, réessaie.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>{title}</div>
      {files.length === 0 && <p className="hint">Aucune pièce.</p>}
      <ul style={{ listStyle: "none", padding: 0, margin: "0 0 8px" }}>
        {files.map((file) => (
          <li key={file.id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "4px 0", flexWrap: "wrap" }}>
            <a href={dossierFileUrl(brmEventId, file.id)} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline", wordBreak: "break-all" }}>
              {file.fileName}
            </a>
            {onAnalyse && ["application/pdf", "image/png", "image/jpeg", "image/webp"].includes(file.fileMimeType) && (
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onAnalyse(file);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Pré-remplir depuis ce document
              </button>
            )}
            <button type="button" className="ghost" onClick={() => handleRemove(file)} disabled={busy} aria-label={`Supprimer ${file.fileName}`}>
              Retirer
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="ghost" onClick={() => inputRef.current?.click()} disabled={busy}>
        {busy ? "Envoi…" : "Ajouter une pièce"}
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif"
        hidden
        onChange={handleChange}
        aria-label={`Ajouter une pièce : ${title}`}
      />
      {message && (
        <p role="alert" className="hint" style={{ color: "var(--bad, #c0392b)" }}>
          {message}
        </p>
      )}
    </div>
  );
}
