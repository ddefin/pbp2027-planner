import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../../api/auth";
import { getTelegramStatus, type TelegramStatus } from "../../api/profile";
import { testTrackingChannel, updateRoadbook, type AnnounceStatus } from "../../api/roadbooks";
import { useAuth } from "../../context/AuthContext";
import { Disclosure } from "../Disclosure";
import { isTrackerUrl } from "../../../../src/shared/trackerUrl";

const GARMIN_HOSTS = ["livetrack.garmin.com", "share.garmin.com", "connect.garmin.com", "gar.mn"];

function isGarminUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "https:" && GARMIN_HOSTS.includes(u.hostname);
  } catch {
    return false;
  }
}

const hhmm = (iso: string) => new Date(iso).toLocaleString("fr-FR", { weekday: "short", hour: "2-digit", minute: "2-digit" });

// Carte « Garmin LiveTrack » : c'est le compteur qui envoie sa position (via Garmin
// Connect), sans rien demander au téléphone ni au serveur.
export function LiveTrackCard({
  roadbookId,
  liveTrackUrl,
  onSaved,
}: {
  roadbookId: string;
  liveTrackUrl: string | null;
  onSaved: (patch: { liveTrackUrl: string | null }) => void;
}) {
  const [url, setUrl] = useState(liveTrackUrl ?? "");
  const [state, setState] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    const value = url.trim();
    if (value && !isGarminUrl(value) && !isTrackerUrl(value)) {
      setState({ kind: "error", text: "Colle le lien LiveTrack reçu de Garmin (https://livetrack.garmin.com/…) ou un lien de suivi lameteoducyclo.fr." });
      return;
    }
    try {
      await updateRoadbook(roadbookId, { liveTrackUrl: value || null });
      onSaved({ liveTrackUrl: value || null });
      setState({ kind: "ok", text: value ? "✓ Lien enregistré : visible par tes proches et sur le canal." : "✓ Lien retiré." });
    } catch (err) {
      setState({ kind: "error", text: err instanceof ApiError && err.status === 400 ? "Lien refusé : seuls les liens Garmin LiveTrack et le suivi de lameteoducyclo.fr sont acceptés." : "Échec de l'enregistrement." });
    }
  }

  return (
    <Disclosure
      title="📡 Garmin LiveTrack ou tracker GPS"
      summary={liveTrackUrl ? "✓ Lien enregistré — visible par tes proches" : "Non renseigné (optionnel)"}
      tone={liveTrackUrl ? "ok" : "muted"}
      storageKey="rb.partage.livetrack"
    >
      <p className="hint" style={{ margin: 0 }}>
        C'est ton compteur Garmin qui envoie sa position (via Garmin Connect) : rien à faire sur cette page. Démarre LiveTrack au
        départ, copie le lien de l'email ou de l'app Garmin Connect, colle-le ici. Le lien change à chaque activité. Avec un tracker GPS relié à
        lameteoducyclo.fr, colle plutôt le lien de suivi créé dans son espace admin : départ, contrôles, étapes et arrivée
        seront pointés tout seuls, et annoncés sur le canal si la publication est activée. Le lien y figure : toute personne du
        canal pourra ouvrir le suivi.
      </p>
      <form onSubmit={save} style={{ display: "flex", gap: 6 }}>
        <input
          className="rb-input"
          style={{ flex: 1 }}
          type="url"
          inputMode="url"
          placeholder="https://livetrack.garmin.com/session/…"
          aria-label="Lien Garmin LiveTrack"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setState(null);
          }}
        />
        <button type="submit" className="ghost">
          Enregistrer
        </button>
      </form>
      {state && <div role="status" className={`live-feedback live-feedback-${state.kind}`}>{state.text}</div>}
    </Disclosure>
  );
}

function isBeaconUrl(v: string): boolean {
  try {
    const u = new URL(v);
    if (u.protocol !== "https:") return false;
    if (u.hostname === "strava.app.link") return u.pathname.length > 1;
    return (u.hostname === "www.strava.com" || u.hostname === "strava.com") && /^\/beacon\/./.test(u.pathname);
  } catch {
    return false;
  }
}

// Carte « Strava Beacon » : même principe que LiveTrack, mais depuis l'app Strava
// (abonnement Strava requis). Le lien est montré aux proches en haut de leur page.
export function BeaconCard({
  roadbookId,
  beaconUrl,
  onSaved,
}: {
  roadbookId: string;
  beaconUrl: string | null;
  onSaved: (patch: { beaconUrl: string | null }) => void;
}) {
  const [url, setUrl] = useState(beaconUrl ?? "");
  const [state, setState] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    const value = url.trim();
    if (value && !isBeaconUrl(value)) {
      setState({ kind: "error", text: "Colle le lien Beacon envoyé par Strava (https://www.strava.com/beacon/…)." });
      return;
    }
    try {
      await updateRoadbook(roadbookId, { beaconUrl: value || null });
      onSaved({ beaconUrl: value || null });
      setState({ kind: "ok", text: value ? "✓ Lien enregistré : visible par tes proches et sur le canal." : "✓ Lien retiré." });
    } catch (err) {
      setState({ kind: "error", text: err instanceof ApiError && err.status === 400 ? "Lien refusé : seuls les liens Strava Beacon sont acceptés." : "Échec de l'enregistrement." });
    }
  }

  return (
    <Disclosure
      title="📡 Strava Beacon"
      summary={beaconUrl ? "✓ Lien enregistré — visible par tes proches" : "Non renseigné (optionnel)"}
      tone={beaconUrl ? "ok" : "muted"}
      storageKey="rb.partage.beacon"
    >
      <p className="hint" style={{ margin: 0 }}>
        Dans l'app Strava, active Beacon au démarrage de l'enregistrement, puis copie le lien de partage et colle-le ici. Le
        téléphone envoie alors sa position en continu (consomme de la batterie). Le lien change à chaque activité.
      </p>
      <form onSubmit={save} style={{ display: "flex", gap: 6 }}>
        <input
          className="rb-input"
          style={{ flex: 1 }}
          type="url"
          inputMode="url"
          placeholder="https://www.strava.com/beacon/…"
          aria-label="Lien Strava Beacon"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setState(null);
          }}
        />
        <button type="submit" className="ghost">
          Enregistrer
        </button>
      </form>
      {state && <div role="status" className={`live-feedback live-feedback-${state.kind}`}>{state.text}</div>}
    </Disclosure>
  );
}

// Carte « Canal Telegram » : publication automatique du résumé à chaque pointage, état de
// la dernière publication, test admin, et mode d'emploi pour pointer depuis Telegram.
export function TelegramCard({
  roadbookId,
  telegramAnnounce,
  announceStatus,
  onSaved,
}: {
  roadbookId: string;
  telegramAnnounce: boolean;
  announceStatus?: AnnounceStatus;
  onSaved: (patch: { telegramAnnounce: boolean }) => void;
}) {
  const { user } = useAuth();
  const [telegram, setTelegram] = useState<TelegramStatus | null>(null);
  const [test, setTest] = useState<{
    busy: boolean;
    text: string | null;
    ok?: boolean;
    configured?: string | null;
    chats?: { chatId: string; title: string; type: string; botStatus: string | null }[];
  }>({ busy: false, text: null });

  useEffect(() => {
    getTelegramStatus().then(setTelegram).catch(() => undefined);
  }, []);

  async function toggle(next: boolean) {
    onSaved({ telegramAnnounce: next });
    await updateRoadbook(roadbookId, { telegramAnnounce: next }).catch(() => onSaved({ telegramAnnounce: !next }));
  }

  async function runTest() {
    setTest({ busy: true, text: null });
    try {
      const r = await testTrackingChannel();
      const source = r.usingFallback ? " — c'est le canal des ACTUALITÉS, TELEGRAM_TRACKING_CHAT_ID n'est pas lue" : "";
      setTest({
        busy: false,
        ok: r.ok,
        configured: r.chatId,
        chats: r.knownChats,
        text: r.ok
          ? `✓ Message de test publié sur le canal ${r.chatId}${source}.`
          : `⚠️ ${r.hint} — Réponse de Telegram : ${r.error}${r.chatId ? ` (identifiant utilisé : ${r.chatId}${source})` : ""}`,
      });
    } catch {
      setTest({ busy: false, ok: false, text: "Test impossible (serveur injoignable)." });
    }
  }

  const failed = telegramAnnounce && Boolean(announceStatus?.lastError);
  const summary = !telegramAnnounce
    ? "Publication désactivée"
    : failed
      ? `⚠ Dernière publication échouée (${hhmm(announceStatus!.lastAttemptAt!)})`
      : announceStatus?.lastAttemptAt
        ? `✓ Dernière publication réussie (${hhmm(announceStatus.lastAttemptAt)})`
        : "Actif — rien publié pour l'instant";

  return (
    <Disclosure
      title="✈️ Canal Telegram du groupe"
      summary={summary}
      tone={!telegramAnnounce ? "muted" : failed ? "error" : announceStatus?.lastAttemptAt ? "ok" : "muted"}
      storageKey="rb.partage.telegram"
    >

      <label className="rb-check">
        <input type="checkbox" checked={telegramAnnounce} onChange={(e) => void toggle(e.target.checked)} />
        <span>
          Publier un résumé de ma situation sur le canal à chaque pointage{" "}
          <span className="hint">(km, avance/retard, moyennes, ville, arrivée estimée, météo)</span>
        </span>
      </label>

      {telegramAnnounce && announceStatus?.lastAttemptAt && (
        <div role="status" className={`live-feedback live-feedback-${announceStatus.lastError ? "error" : "ok"}`}>
          {announceStatus.lastError ? (
            <>
              ⚠️ Dernière publication ÉCHOUÉE ({hhmm(announceStatus.lastAttemptAt)}) : {announceStatus.hint}
              <div style={{ fontWeight: 400, fontSize: 12, marginTop: 2 }}>Réponse de Telegram : {announceStatus.lastError}</div>
            </>
          ) : (
            <>✓ Dernière publication réussie ({hhmm(announceStatus.lastAttemptAt)})</>
          )}
        </div>
      )}

      <div className="rb-telegram-help">
        <strong>Pointer depuis Telegram</strong> (sans ouvrir le site)
        {telegram && !telegram.configured ? (
          <p className="hint" style={{ margin: "4px 0 0" }}>Le bot Telegram n'est pas configuré sur ce serveur.</p>
        ) : telegram && !telegram.linked ? (
          <p className="hint" style={{ margin: "4px 0 0" }}>Lie d'abord ton compte : « Mon profil » → section Telegram.</p>
        ) : (
          <ul className="hint" style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            <li>
              Envoie ta position au bot{telegram?.botUsername ? ` @${telegram.botUsername}` : ""} : 📎 → Position → « Envoyer ma position
              actuelle » (un seul relevé, pas la position en direct)
            </li>
            <li>
              ou <code>/km 125</code>, ou <code>/cp</code> puis <code>/cp 2</code> au contrôle, ou <code>/statut</code>
            </li>
          </ul>
        )}
      </div>

      {user?.isAdmin && (
        <div className="rb-admin-test">
          <button type="button" className="ghost" disabled={test.busy} onClick={runTest}>
            {test.busy ? "Test en cours…" : "🔧 Tester la publication sur le canal (admin)"}
          </button>
          {test.text && <div role="status" className={`live-feedback live-feedback-${test.ok ? "ok" : "error"}`}>{test.text}</div>}
          {test.chats && (
            <div className="rb-known-chats">
              <strong>Canaux et groupes connus du bot</strong>
              {test.chats.length === 0 ? (
                <p className="hint" style={{ margin: "4px 0 0" }}>
                  Aucun pour l'instant. Ajoute le bot comme administrateur du canal (ou retire-le puis rajoute-le s'il y était déjà),
                  publie un message dans le canal, puis relance le test.
                </p>
              ) : (
                <ul className="hint" style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                  {test.chats.map((c) => (
                    <li key={c.chatId}>
                      « {c.title} » → <code>{c.chatId}</code>
                      {c.botStatus === "administrator" ? " · bot administrateur ✓" : c.botStatus ? ` · bot : ${c.botStatus} ✗ (doit être administrateur)` : ""}
                      {c.chatId === test.configured ? " · ← identifiant configuré" : ""}
                    </li>
                  ))}
                </ul>
              )}
              {test.chats.length > 0 && !test.chats.some((c) => c.chatId === test.configured) && (
                <p className="hint" style={{ margin: "4px 0 0" }}>
                  L'identifiant configuré ne correspond à aucun de ces canaux : mets la bonne valeur dans TELEGRAM_TRACKING_CHAT_ID
                  (fichier <code>.env.production</code>), puis <code>sudo docker compose up -d --force-recreate</code>.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </Disclosure>
  );
}

// Carte du groupe le jour J : consentement explicite, désactivé par défaut.
export function GroupShareCard({ roadbookId, groupShare, onSaved }: { roadbookId: string; groupShare: boolean; onSaved: (patch: { groupShare: boolean }) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function toggle(next: boolean) {
    setBusy(true);
    setError(false);
    try {
      await updateRoadbook(roadbookId, { groupShare: next });
      onSaved({ groupShare: next });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Disclosure title="🗺️ Carte du groupe" summary={groupShare ? "✓ Visible des membres pendant ce brevet" : "Désactivé — ton pointage reste privé"} tone={groupShare ? "ok" : "muted"} storageKey="rb.partage.groupe">
      <label style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="checkbox" checked={groupShare} disabled={busy} onChange={(e) => void toggle(e.target.checked)} style={{ width: 20, height: 20, marginTop: 2, flex: "none" }} />
        <span>
          <strong>Montrer mon dernier pointage aux membres du groupe</strong>
          <span className="hint" style={{ display: "block", margin: "2px 0 0" }}>
            Pendant ce brevet seulement (de 12 h avant le départ à 6 h après le délai), sur la page « Carte du groupe ». Seuls tes pointages volontaires sont montrés : aucun suivi GPS continu.
          </span>
        </span>
      </label>
      {error && <p className="hint" style={{ color: "var(--bad)", margin: 0 }}>Échec de l'enregistrement.</p>}
    </Disclosure>
  );
}
