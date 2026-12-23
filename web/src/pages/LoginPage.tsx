import { useEffect, useRef, useState, type FormEvent } from "react";
import { WebAuthnAbortService, browserSupportsWebAuthn, browserSupportsWebAuthnAutofill } from "@simplewebauthn/browser";
import { Fingerprint } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError, login } from "../api/auth";
import { useAuth } from "../context/AuthContext";
import { DaysToPbp } from "../components/DaysToPbp";
import { AuthLayout } from "../components/AuthLayout";
import { PasswordInput } from "../components/PasswordInput";
import { isCancelled, loginWithPasskey } from "../api/passkeys";

const ERROR_MESSAGES: Record<string, string> = {
  invalid_credentials: "Email ou mot de passe incorrect.",
  account_locked: "Compte verrouillé temporairement après trop d'échecs. Réessaie dans quelques minutes.",
  account_suspended: "Ce compte est suspendu. Contacte l'administrateur du site.",
  too_many_requests: "Trop de tentatives. Réessaie dans quelques minutes.",
  invalid_input: "Formulaire invalide.",
  unknown_passkey: "Cette clé d'accès n'est plus reconnue. Connecte-toi avec ton mot de passe, puis réactive Face ID / Touch ID dans « Mon profil ».",
  challenge_expired: "Le délai est dépassé, réessaie.",
};

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return ERROR_MESSAGES[err.code] ?? "Une erreur est survenue.";
  return "Une erreur est survenue.";
}

export function LoginPage() {
  const { refresh } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const passkeys = useRef(browserSupportsWebAuthn()).current;

  // Après connexion : accueil. On ne revient sur la page demandée que dans deux cas
  // voulus : l'espace d'administration (/admin…) et le retour depuis Strava (?strava=…).
  // Chemin interne uniquement (jamais un autre site).
  async function done() {
    await refresh();
    const next = new URLSearchParams(window.location.search).get("next");
    const internal = next !== null && next.startsWith("/") && !next.startsWith("//");
    const wanted = internal && (/^\/admin(\/|$|\?|#)/.test(next!) || (/^\/profil\b/.test(next!) && next!.includes("strava=")));
    navigate(wanted ? next! : "/", { replace: true });
  }

  // Remplissage automatique : sur iPhone / Chrome, le champ e-mail propose directement la clé
  // d'accès (« Se connecter avec Face ID »), sans même toucher au bouton.
  useEffect(() => {
    if (!passkeys) return;
    let active = true;
    browserSupportsWebAuthnAutofill().then((ok) => {
      if (!ok || !active) return;
      loginWithPasskey(true)
        .then(() => {
          if (active) return done();
        })
        .catch((e) => {
          if (active && !isCancelled(e)) setError(errorMessage(e));
        });
    });
    return () => {
      active = false;
      WebAuthnAbortService.cancelCeremony();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handlePasskey() {
    setError(null);
    setBusy(true);
    try {
      await loginWithPasskey();
      await done();
    } catch (err) {
      if (!isCancelled(err)) setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email, password);
      await done();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
        <div className="brand">
          PBP<span>2027</span>
          <DaysToPbp />
        </div>

        <form onSubmit={handleSubmit}>
          <h1>Connexion</h1>
          <p className="auth-lede">
            Le suivi du groupe vers Paris-Brest-Paris, <span>du 22 au 26 août 2027</span>
          </p>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              autoComplete={passkeys ? "username webauthn" : "email"}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="password">Mot de passe</label>
            <PasswordInput id="password" autoComplete="current-password" value={password} onChange={setPassword} />
          </div>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? "Connexion…" : "Se connecter"}
          </button>
          <p className="hint" style={{ marginTop: 14, marginBottom: 0 }}>
            <Link to="/mot-de-passe-oublie">Mot de passe oublié ?</Link>
          </p>
          {passkeys && (
            <div className="pk-login">
              <span className="pk-or">ou</span>
              <button type="button" className="pk-login-btn" onClick={handlePasskey} disabled={busy}>
                <Fingerprint size={20} aria-hidden="true" />
                Se connecter avec Face ID / Touch ID
              </button>
              <p className="pk-login-hint">Ou empreinte, code du téléphone… une fois activé dans « Mon profil ».</p>
            </div>
          )}
        </form>
    </AuthLayout>
  );
}
