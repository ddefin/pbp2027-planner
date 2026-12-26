import { useEffect, useRef, useState, type FormEvent } from "react";
import { WebAuthnAbortService, browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, platformAuthenticatorIsAvailable } from "@simplewebauthn/browser";
import { Fingerprint } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError, login } from "../api/auth";
import { useAuth } from "../context/AuthContext";
import { DaysToPbp } from "../components/DaysToPbp";
import { AuthLayout } from "../components/AuthLayout";
import { PasswordInput } from "../components/PasswordInput";
import { PasskeyOffer } from "../components/PasskeyOffer";
import { isCancelled, loginWithPasskey } from "../api/passkeys";
import { connectionError } from "../lib/connectionError";
import { biometryName, forgetDevice, lastUser, passkeyOfferPostponed, passkeyUsedHere, setPasskeyUsedHere } from "../lib/device";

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
  const known = err instanceof ApiError ? ERROR_MESSAGES[err.code] : undefined;
  return known ?? connectionError(err) ?? "Une erreur est survenue. Réessaie.";
}

export function LoginPage() {
  const { refresh } = useAuth();
  const navigate = useNavigate();

  const [who, setWho] = useState(lastUser); // déjà venu sur cet appareil
  const [email, setEmail] = useState(who?.email ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const passkeys = useRef(browserSupportsWebAuthn()).current;
  const [passkeyFirst, setPasskeyFirst] = useState(passkeys && passkeyUsedHere());
  const [offer, setOffer] = useState<string | null>(null); // prénom, quand on propose d'activer Face ID
  // Curseur posé d'office sur ordinateur seulement : sur téléphone, le clavier cacherait la page.
  const desktop = useRef(window.matchMedia("(hover: hover) and (pointer: fine)").matches).current;

  // Après connexion : accueil. On ne revient sur la page demandée que dans deux cas
  // voulus : l'espace d'administration (/admin…) et le retour depuis Strava (?strava=…).
  // Chemin interne uniquement (jamais un autre site).
  function leave() {
    const next = new URLSearchParams(window.location.search).get("next");
    const internal = next !== null && next.startsWith("/") && !next.startsWith("//");
    const wanted = internal && (/^\/admin(\/|$|\?|#)/.test(next!) || (/^\/profil\b/.test(next!) && next!.includes("strava=")));
    navigate(wanted ? next! : "/", { replace: true });
  }
  async function done() {
    await refresh();
    leave();
  }

  // Proposer Face ID après une connexion par mot de passe : seulement si l'appareil le gère,
  // si aucune clé n'y a encore servi (une clé sur le Mac n'aide pas forcément l'iPhone), et si
  // on n'a pas répondu « Plus tard » ce mois-ci.
  async function shouldOffer(): Promise<boolean> {
    if (!passkeys || passkeyUsedHere() || passkeyOfferPostponed()) return false;
    try {
      return await platformAuthenticatorIsAvailable();
    } catch {
      return false;
    }
  }

  function showPasskeyError(err: unknown, byClick = false) {
    if (isCancelled(err)) {
      // Le navigateur ne dit pas si la personne a annulé ou si aucune clé n'existe ici : on
      // explique les deux, plutôt que de ne rien afficher.
      if (byClick)
        setError(
          passkeyUsedHere()
            ? "Connexion annulée. Réessaie, ou utilise ton mot de passe."
            : `Aucune clé utilisée. Si tu n'as pas encore activé ${biometryName()} sur cet appareil, connecte-toi avec ton mot de passe : on te proposera de l'activer juste après.`,
        );
      return;
    }
    if ((err as Error | undefined)?.name === "SecurityError" || (err as { code?: string } | undefined)?.code === "ERROR_INVALID_RP_ID") {
      setError("Les clés d'accès sont mal configurées sur le serveur (PUBLIC_URL). Utilise ton mot de passe et préviens l'administrateur.");
      return;
    }
    if (err instanceof ApiError && err.code === "unknown_passkey") {
      setPasskeyUsedHere(false);
      setPasskeyFirst(false);
    }
    setError(errorMessage(err));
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
          if (active) showPasskeyError(e);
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
      showPasskeyError(err, true);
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
      const propose = await shouldOffer();
      await refresh();
      if (propose) setOffer(lastUser()?.prenom ?? "");
      else leave();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function forget() {
    forgetDevice();
    setWho(null);
    setPasskeyFirst(false);
    setEmail("");
    setPassword("");
    setError(null);
  }

  if (offer !== null) {
    return (
      <AuthLayout>
        <PasskeyOffer prenom={offer} onDone={leave} />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <div className="brand">
        PBP<span>2027</span>
        <DaysToPbp />
      </div>

      <form onSubmit={handleSubmit}>
        <h1>{who ? `Bon retour, ${who.prenom}` : "Connexion"}</h1>
        <p className="auth-lede">
          {who ? (
            <button type="button" className="auth-notme" onClick={forget}>
              Ce n'est pas toi ?
            </button>
          ) : (
            <>
              Le suivi du groupe vers Paris-Brest-Paris, <span>du 22 au 26 août 2027</span>
            </>
          )}
        </p>
        {error && <div className="error-banner" role="alert">{error}</div>}
        {passkeyFirst && (
          <div className="pk-login is-first">
            <button type="button" className="primary pk-login-main" onClick={handlePasskey} disabled={busy}>
              <Fingerprint size={20} aria-hidden="true" />
              Continuer avec {biometryName()}
            </button>
            <span className="pk-or">ou</span>
          </div>
        )}
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete={passkeys ? "username webauthn" : "email"}
            autoFocus={desktop && !who}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="password">Mot de passe</label>
          <PasswordInput
            id="password"
            autoComplete={passkeys ? "current-password webauthn" : "current-password"}
            autoFocus={desktop && !!who && !passkeyFirst}
            value={password}
            onChange={setPassword}
          />
        </div>
        <button className={passkeyFirst ? "auth-secondary" : "primary"} type="submit" disabled={busy}>
          {busy ? "Connexion…" : "Se connecter"}
        </button>
        <p className="hint auth-links">
          <Link to="/mot-de-passe-oublie">Mot de passe oublié ?</Link>
          {passkeys && !passkeyFirst && (
            <button type="button" className="auth-notme" onClick={handlePasskey} disabled={busy}>
              Utiliser {biometryName()}
            </button>
          )}
        </p>
      </form>
    </AuthLayout>
  );
}
