import { useState, type KeyboardEvent } from "react";
import { Eye, EyeOff } from "lucide-react";

// Champ mot de passe avec bouton « afficher / masquer » et alerte « Majuscules activées » :
// les deux causes les plus fréquentes d'échec de connexion.
export function PasswordInput({
  id,
  value,
  onChange,
  autoComplete,
  minLength = 10,
  required = true,
  autoFocus = false,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: "current-password" | "current-password webauthn" | "new-password";
  minLength?: number;
  required?: boolean;
  autoFocus?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const [caps, setCaps] = useState(false);
  const checkCaps = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.("CapsLock") ?? false);

  return (
    <>
      <div className="pw-field">
        <input
          id={id}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required={required}
          minLength={minLength}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={checkCaps}
          onKeyUp={checkCaps}
          onBlur={() => setCaps(false)}
          aria-describedby={caps ? `${id}-caps` : undefined}
        />
        <button
          type="button"
          className="pw-toggle"
          onMouseDown={(e) => e.preventDefault()} // garde le curseur dans le champ
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
          aria-pressed={visible}
          aria-controls={id}
          title={visible ? "Masquer" : "Afficher"}
        >
          {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
        </button>
      </div>
      {caps && (
        <p id={`${id}-caps`} className="pw-caps" role="status">
          ⇪ Majuscules activées
        </p>
      )}
    </>
  );
}
