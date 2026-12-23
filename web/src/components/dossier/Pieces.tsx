import { useRef, useState, type DragEvent } from "react";
import { FileImage, FileText, Sparkles, Trash2, Upload } from "lucide-react";
import { dossierFileUrl, type DossierFile } from "../../api/brmDossier";
import { uploadErrorMessage } from "./utils";

const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif";
const READABLE = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
const ADDED = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" });

// Liste de pièces + zone de dépôt (clic ou glisser-déposer).
export function Pieces({
  brmEventId,
  files,
  label,
  onUpload,
  onRemove,
  onAnalyse,
  canRemove = () => true,
}: {
  brmEventId: string;
  files: DossierFile[];
  label: string;
  onUpload: (file: File) => Promise<void>;
  onRemove: (fileId: string) => Promise<void>;
  onAnalyse?: (file: DossierFile) => Promise<void>;
  canRemove?: (file: DossierFile) => boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState(""); // annoncé aux lecteurs d'écran

  async function send(list: File[]) {
    if (list.length === 0) return;
    setBusy("upload");
    setMessage(null);
    setDone("Envoi en cours");
    try {
      for (const file of list) await onUpload(file);
      setDone(list.length > 1 ? `${list.length} documents ajoutés` : `${list[0].name} ajouté`);
    } catch (err) {
      setDone("");
      setMessage(uploadErrorMessage(err));
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function handleRemove(file: DossierFile) {
    if (!confirm(`Supprimer « ${file.fileName} » ? Cette action est définitive.`)) return;
    setBusy(file.id);
    setMessage(null);
    try {
      await onRemove(file.id);
      setDone(`${file.fileName} supprimé`);
      dropRef.current?.focus();
    } catch {
      setMessage("Suppression impossible, réessaie.");
    } finally {
      setBusy(null);
    }
  }

  async function handleAnalyse(file: DossierFile) {
    if (!onAnalyse) return;
    setBusy(`a-${file.id}`);
    try {
      await onAnalyse(file);
    } finally {
      setBusy(null);
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    if (!busy) send(Array.from(e.dataTransfer.files));
  }

  return (
    <div className="dz-pieces">
      <span className="sr-only" role="status">
        {done}
      </span>
      {files.length > 0 && (
        <ul className="dz-filelist">
          {files.map((file) => {
            const Icon = file.fileMimeType === "application/pdf" ? FileText : FileImage;
            return (
              <li key={file.id} className="dz-file">
                <Icon size={18} aria-hidden="true" className="dz-file-icon" />
                <a className="dz-file-name" href={dossierFileUrl(brmEventId, file.id)} target="_blank" rel="noopener noreferrer">
                  {file.fileName}
                </a>
                <span className="dz-file-date">{ADDED.format(new Date(file.createdAt))}</span>
                <span className="dz-file-actions">
                  {onAnalyse && READABLE.includes(file.fileMimeType) && (
                    <button type="button" className="dz-chip-btn" disabled={busy !== null} onClick={() => handleAnalyse(file)}>
                      <Sparkles size={14} aria-hidden="true" />
                      {busy === `a-${file.id}` ? "Lecture…" : "Pré-remplir"}
                      <span className="sr-only"> depuis {file.fileName}</span>
                    </button>
                  )}
                  {canRemove(file) && (
                    <button
                      type="button"
                      className="dz-icon-btn"
                      disabled={busy !== null}
                      onClick={() => handleRemove(file)}
                      aria-label={`Supprimer ${file.fileName}`}
                      title="Supprimer"
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <button
        type="button"
        ref={dropRef}
        className={`dz-drop${over ? " is-over" : ""}`}
        disabled={busy === "upload"}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <Upload size={16} aria-hidden="true" />
        <span>{busy === "upload" ? "Envoi…" : label}</span>
        <small>PDF, photo ou capture · 10 Mo max</small>
      </button>
      <input ref={inputRef} type="file" multiple accept={ACCEPT} hidden onChange={(e) => send(Array.from(e.target.files ?? []))} aria-label={label} />
      {message && (
        <p role="alert" className="dz-error">
          {message}
        </p>
      )}
    </div>
  );
}
