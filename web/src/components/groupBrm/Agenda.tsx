import { useEffect, useState } from "react";
import { CalendarPlus } from "lucide-react";
import { createAgendaFeed, deleteAgendaFeed, getAgendaFeed } from "../../api/agenda";
import { agendaDates, agendaPlace, agendaText, agendaTitle, type AgendaBrevet } from "../../../../src/shared/agenda";
import { Disclosure } from "../Disclosure";
import { Dropdown } from "../nav/Dropdown";
import { CopyField } from "../strava/AiConnectors";

function googleLink(b: AgendaBrevet): string {
  const { start, end } = agendaDates(b);
  const q = new URLSearchParams({ action: "TEMPLATE", text: agendaTitle(b), dates: `${start}/${end}`, location: agendaPlace(b), details: agendaText(b) });
  return `https://calendar.google.com/calendar/render?${q}`;
}

// Les deux façons d'ajouter UN brevet, à placer dans un menu déroulant.
export function AgendaItems({ event, close }: { event: AgendaBrevet; close: () => void }) {
  return (
    <>
      <a role="menuitem" className="app-dd-item" href={`/api/agenda/brm/${event.id}.ics`} onClick={close}>
        <CalendarPlus size={16} aria-hidden="true" /> iPhone, Mac, Outlook
      </a>
      <a role="menuitem" className="app-dd-item" href={googleLink(event)} target="_blank" rel="noreferrer" onClick={close}>
        <CalendarPlus size={16} aria-hidden="true" /> Google Agenda (Android)
      </a>
    </>
  );
}

// Ajout d'un seul brevet : une copie, que la personne gère ensuite dans son agenda.
export function AgendaMenu({ event }: { event: AgendaBrevet }) {
  return (
    <Dropdown
      className="ag-menu"
      label={`Ajouter à mon agenda : ${agendaTitle(event)}`}
      trigger={
        <>
          <CalendarPlus size={15} aria-hidden="true" /> Agenda
        </>
      }
    >
      {(close) => <AgendaItems event={event} close={() => close()} />}
    </Dropdown>
  );
}

// Abonnement : tous mes brevets « Inscrit », tenus à jour par l'agenda lui-même.
export function AgendaFeed() {
  const [path, setPath] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    getAgendaFeed().then(setPath).catch(() => setPath(undefined));
  }, []);

  async function run(action: () => Promise<string | null>) {
    setBusy(true);
    setError(false);
    try {
      setPath(await action());
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (path === undefined) return null;
  const url = path ? `${window.location.origin}${path}` : "";
  const webcal = url.replace(/^https?:/, "webcal:");
  return (
    <div className="ag-feed">
      <Disclosure
        title="📅 Mes brevets dans mon agenda"
        summary={path ? "✓ Abonnement créé" : "iPhone, Android, Gmail, Outlook : mise à jour automatique"}
        tone={path ? "ok" : "muted"}
        storageKey="calendrier.agenda"
      >
        <p className="ag-text">
          Abonne ton agenda une seule fois : chaque brevet que tu passes en « Inscrit » s'y ajoute, et il en sort si tu changes d'avis.
        </p>
        {path ? (
          <>
            <div className="ag-buttons">
              <a className="ghost" href={webcal}>iPhone, iPad, Mac</a>
              <a className="ghost" href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`} target="_blank" rel="noreferrer">Google Agenda</a>
              <a className="ghost" href={`https://outlook.live.com/calendar/0/addfromweb?${new URLSearchParams({ url, name: "Mes brevets PBP 2027" })}`} target="_blank" rel="noreferrer">Outlook</a>
            </div>
            <p className="ag-text">
              <strong>Android et Gmail :</strong> appuie sur « Google Agenda » depuis un ordinateur, l'appli du téléphone ne permet pas de s'abonner. Les brevets apparaissent ensuite aussi sur ton téléphone. Google peut mettre un jour à voir un changement.
            </p>
            <p className="ag-text">Si le bouton ne marche pas, copie cette adresse dans ton agenda (« Ajouter à partir de l'URL ») :</p>
            <CopyField label="Adresse de mon agenda" value={url} />
            <p className="ag-text gb-muted">Garde cette adresse pour toi : elle montre tes brevets à qui la possède, mais ni ton dossier ni tes logements.</p>
            <div className="ag-buttons">
              <button type="button" className="ghost" disabled={busy} onClick={() => confirm("L'adresse actuelle ne marchera plus : il faudra réabonner tes agendas. Continuer ?") && void run(createAgendaFeed)}>Changer l'adresse</button>
              <button type="button" className="ghost rb-danger" disabled={busy} onClick={() => confirm("Couper l'abonnement ? Tes agendas ne se mettront plus à jour.") && void run(deleteAgendaFeed)}>Couper</button>
            </div>
          </>
        ) : (
          <div className="ag-buttons">
            <button type="button" className="ghost active" disabled={busy} onClick={() => void run(createAgendaFeed)}>{busy ? "Création…" : "Créer mon abonnement"}</button>
          </div>
        )}
        {error && <div className="error-banner" role="alert">L'action a échoué : réessaie.</div>}
      </Disclosure>
    </div>
  );
}
