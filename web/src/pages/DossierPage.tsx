import { useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { useBrmDossier } from "../hooks/useBrmDossier";
import { useBrmEvents } from "../hooks/useBrmEvents";
import { dossierFileUrl, type Dossier, type DossierFile, type DossierFileKind, type DossierInput, type DossierStatut } from "../api/brmDossier";
import { ApiError } from "../api/auth";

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
  const event = brm.events?.find((e) => e.id === id);

  return (
    <div className="wrap-wide">
      <div style={{ marginBottom: 16 }}>
        <Link to="/" className="hint" style={{ textDecoration: "underline" }}>
          ← Retour au tableau de bord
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
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((prev) => ({ ...prev, [k]: e.target.value }));

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await onSave(f);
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
          <label style={labelStyle}>
            Adresse
            <input type="text" maxLength={300} value={f.hebergementAdresse} onChange={set("hebergementAdresse")} style={inputStyle} />
          </label>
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
          />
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
}: {
  title: string;
  kind: DossierFileKind;
  brmEventId: string;
  files: DossierFile[];
  onUpload: (kind: DossierFileKind, file: File) => Promise<void>;
  onRemove: (fileId: string) => Promise<void>;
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
