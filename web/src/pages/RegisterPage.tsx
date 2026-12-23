import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { register } from "../api/auth";
import { DaysToPbp } from "../components/DaysToPbp";
import { connectionError } from "../lib/connectionError";
import { AuthLayout } from "../components/AuthLayout";
import { PasswordInput } from "../components/PasswordInput";

export function RegisterPage() {
  const navigate = useNavigate();
  const [prenom, setPrenom] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await register(email, password, prenom.trim());
      setDone(true);
    } catch (err) {
      setError(connectionError(err) ?? "Le compte n'a pas pu être créé. Vérifie les champs, puis réessaie.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthLayout>
          <h1>Compte créé</h1>
          <p className="hint">Tu peux maintenant te connecter.</p>
          <button className="primary" onClick={() => navigate("/login")}>
            Aller à la connexion
          </button>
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
          <h1>Créer un compte</h1>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <div className="field">
            <label htmlFor="prenom">Prénom</label>
            <input
              id="prenom"
              type="text"
              autoComplete="given-name"
              required
              maxLength={60}
              value={prenom}
              onChange={(e) => setPrenom(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Mot de passe (10 caractères min.)</label>
            <PasswordInput id="password" autoComplete="new-password" value={password} onChange={setPassword} />
          </div>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? "Création…" : "Créer le compte"}
          </button>
        </form>
        <p className="hint" style={{ marginTop: 16 }}>
          Déjà un compte ? <Link to="/login">Se connecter</Link>
        </p>
      </AuthLayout>
  );
}
