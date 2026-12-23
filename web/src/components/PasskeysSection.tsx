import { useEffect, useState } from "react";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { Cloud, Fingerprint, Pencil, Smartphone, Trash2 } from "lucide-react";
import { addPasskey, deletePasskey, isAlreadyRegistered, isCancelled, listPasskeys, renamePasskey, type Passkey } from "../api/passkeys";
import { ApiError } from "../api/auth";
import { setPasskeyUsedHere } from "../lib/device";

const DAY = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric" });

// « Mon profil » : se connecter sans mot de passe (Face ID, Touch ID, empreinte, code de l'appareil).
export function PasskeysSection() {
  const supported = browserSupportsWebAuthn();
  const [keys, setKeys] = useState<Passkey[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    listPasskeys()
      .then(setKeys)
      .catch(() => setKeys([]));
  }, []);

  async function add() {
    setBusy(true);
    setMsg(null);
    try {
      const p = await addPasskey();
      setKeys((prev) => [...(prev ?? []), p]);
      setMsg({ ok: true, text: `C'est prêt : la prochaine fois, connecte-toi avec « ${p.name} », sans mot de passe.` });
    } catch (e) {
      if (isCancelled(e)) setMsg(null);
      else if (isAlreadyRegistered(e)) setMsg({ ok: false, text: "Cet appareil a déjà une clé d'accès pour ton compte." });
      else if (e instanceof ApiError && e.code === "too_many_passkeys") setMsg({ ok: false, text: "10 clés au maximum : supprimes-en une d'abord." });
      else setMsg({ ok: false, text: "L'enregistrement n'a pas abouti, réessaie." });
    } finally {
      setBusy(false);
    }
  }

  async function saveName() {
    if (!editing) return;
    const name = editing.name.trim();
    if (!name) return setEditing(null);
    try {
      await renamePasskey(editing.id, name);
      setKeys((prev) => (prev ?? []).map((k) => (k.id === editing.id ? { ...k, name } : k)));
    } catch {
      setMsg({ ok: false, text: "Renommage impossible, réessaie." });
    }
    setEditing(null);
  }

  async function remove(k: Passkey) {
    if (!confirm(`Supprimer la clé « ${k.name} » ? Tu ne pourras plus te connecter avec elle (ton mot de passe reste valable).`)) return;
    try {
      await deletePasskey(k.id);
      setKeys((prev) => (prev ?? []).filter((x) => x.id !== k.id));
      if (keys?.length === 1) setPasskeyUsedHere(false); // plus aucune clé
    } catch {
      setMsg({ ok: false, text: "Suppression impossible, réessaie." });
    }
  }

  return (
    <div className="pk">
      <p className="hint" style={{ marginTop: 0 }}>
        Connecte-toi d'un regard ou d'un doigt : Face ID, Touch ID, empreinte ou code de ton téléphone. C'est plus rapide et plus sûr qu'un
        mot de passe — ton visage ou ton empreinte ne quittent jamais ton appareil. Ton mot de passe reste valable.
      </p>

      {keys && keys.length > 0 && (
        <ul className="pk-list">
          {keys.map((k) => (
            <li key={k.id} className="pk-item">
              <span className="pk-icon" aria-hidden="true">
                {k.synced ? <Cloud size={18} /> : <Smartphone size={18} />}
              </span>
              <span className="pk-main">
                {editing?.id === k.id ? (
                  <input
                    className="pk-rename"
                    autoFocus
                    maxLength={60}
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveName();
                      if (e.key === "Escape") setEditing(null);
                    }}
                    onBlur={saveName}
                    aria-label="Nom de la clé"
                  />
                ) : (
                  <strong>{k.name}</strong>
                )}
                <small>
                  Ajoutée le {DAY.format(new Date(k.createdAt))}
                  {k.lastUsedAt ? ` · utilisée le ${DAY.format(new Date(k.lastUsedAt))}` : " · pas encore utilisée"}
                  {k.synced ? " · synchronisée sur tes appareils" : ""}
                </small>
              </span>
              <button type="button" className="pk-btn" onClick={() => setEditing({ id: k.id, name: k.name })} aria-label={`Renommer ${k.name}`} title="Renommer">
                <Pencil size={15} aria-hidden="true" />
              </button>
              <button type="button" className="pk-btn is-danger" onClick={() => remove(k)} aria-label={`Supprimer ${k.name}`} title="Supprimer">
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {supported ? (
        <button type="button" className="primary pk-add" onClick={add} disabled={busy || keys === null}>
          <Fingerprint size={18} aria-hidden="true" />
          {busy ? "En attente de Face ID / Touch ID…" : keys && keys.length > 0 ? "Ajouter cet appareil" : "Activer sur cet appareil"}
        </button>
      ) : (
        <p className="hint">Ce navigateur ne gère pas les clés d'accès. Essaie depuis Safari, Chrome ou Edge à jour.</p>
      )}
      {msg && (
        <p role="status" className={msg.ok ? "pk-ok" : "pk-bad"}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
