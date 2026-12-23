import { useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError, login } from "../api/auth";
import { useAuth } from "../context/AuthContext";
import { DaysToPbp } from "../components/DaysToPbp";
import { PosterTilt } from "../components/PosterTilt";
import afficheJpg from "../assets/affiche-pbp2027.jpg";
import afficheWebp from "../assets/affiche-pbp2027.webp";

const ERROR_MESSAGES: Record<string, string> = {
  invalid_credentials: "Email ou mot de passe incorrect.",
  account_locked: "Compte verrouillé temporairement après trop d'échecs. Réessaie dans quelques minutes.",
  account_suspended: "Ce compte est suspendu. Contacte l'administrateur du site.",
  too_many_requests: "Trop de tentatives. Réessaie dans quelques minutes.",
  invalid_input: "Formulaire invalide.",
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
  const posterArea = useRef<HTMLElement>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email, password);
      await refresh();
      // Connexion normale : accueil. On ne revient sur la page demandée que dans deux cas
      // voulus : l'espace d'administration (/admin…) et le retour depuis Strava (?strava=…).
      // Chemin interne uniquement (jamais un autre site).
      const next = new URLSearchParams(window.location.search).get("next");
      const internal = next !== null && next.startsWith("/") && !next.startsWith("//");
      const wanted = internal && (/^\/admin(\/|$|\?|#)/.test(next!) || (/^\/profil\b/.test(next!) && next!.includes("strava=")));
      navigate(wanted ? next! : "/", { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-split">
      {/* Affiche officielle : nette au premier plan, et floutée en fond pour que le panneau
          prenne exactement ses couleurs, quel que soit le format d'écran. */}
      <aside className="auth-poster" ref={posterArea} style={{ ["--poster" as string]: `url(${afficheJpg})` }}>
        <PosterTilt area={posterArea}>
        <picture>
          <source srcSet={afficheWebp} type="image/webp" />
          <img
            src={afficheJpg}
            width={600}
            height={848}
            decoding="async"
            alt="Affiche officielle de Paris-Brest-Paris Randonneur 2027, 21e édition, du 22 au 26 août 2027"
          />
        </picture>
        </PosterTilt>
        <p className="auth-poster-credit">Affiche officielle · Audax Club Parisien</p>
      </aside>

      <section className="auth-side">
      <div className="auth-card">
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
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="password">Mot de passe</label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? "Connexion…" : "Se connecter"}
          </button>
          <p className="hint" style={{ marginTop: 14, marginBottom: 0 }}>
            <Link to="/mot-de-passe-oublie">Mot de passe oublié ?</Link>
          </p>
        </form>
      </div>
      </section>
    </main>
  );
}
