import { useEffect, useRef, useState } from "react";
import { Fingerprint } from "lucide-react";
import { addPasskey, isAlreadyRegistered, isCancelled } from "../api/passkeys";
import { connectionError } from "../lib/connectionError";
import { biometryName, postponePasskeyOffer, setPasskeyUsedHere } from "../lib/device";

// Proposé une fois, juste après une connexion par mot de passe.
export function PasskeyOffer({ prenom, onDone }: { prenom: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // La carte change sans changer de page : le focus sur le titre fait lire le nouveau contenu.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);

  async function activate() {
    setBusy(true);
    setError(null);
    try {
      await addPasskey();
      onDone();
    } catch (e) {
      if (isAlreadyRegistered(e)) {
        setPasskeyUsedHere(true); // clé déjà présente (trousseau synchronisé)
        return onDone();
      }
      if (!isCancelled(e)) setError(connectionError(e) ?? "L'activation n'a pas abouti. Tu pourras réessayer dans « Mon profil ».");
      setBusy(false);
    }
  }

  return (
    <div className="pk-offer">
      <span className="pk-offer-icon" aria-hidden="true">
        <Fingerprint size={30} />
      </span>
      <h1 ref={title} tabIndex={-1} style={{ outline: "none" }}>{prenom ? `Bonjour ${prenom}` : "Bonjour"}</h1>
      <p className="auth-lede">
        La prochaine fois, connecte-toi avec {biometryName()}, sans taper ton mot de passe. Il reste valable dans tous les cas.
      </p>
      {error && <div className="error-banner" role="alert">{error}</div>}
      <button type="button" className="primary" onClick={activate} disabled={busy}>
        {busy ? "En attente de ton appareil…" : "Activer sur cet appareil"}
      </button>
      <button
        type="button"
        className="pk-later"
        disabled={busy}
        onClick={() => {
          postponePasskeyOffer();
          onDone();
        }}
      >
        Plus tard
      </button>
    </div>
  );
}
