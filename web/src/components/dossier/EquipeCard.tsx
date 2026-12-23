import { useState } from "react";
import { LogOut, MapPin, UserPlus, Users } from "lucide-react";
import { Avatar } from "../Avatar";
import { Visibility } from "./Visibility";
import { getCandidats, type Candidat, type EquipeMembre, type Organisation } from "../../api/brmEquipe";

export type OrgForm = Record<keyof Organisation, string>;

export const toOrgForm = (o?: Organisation | null): OrgForm => ({
  rdvDate: o?.rdvDate ?? "",
  rdvHeure: o?.rdvHeure ?? "",
  rdvLieu: o?.rdvLieu ?? "",
  departHeure: o?.departHeure ?? "",
  departAdresse: o?.departAdresse ?? "",
  transport: o?.transport ?? "",
  notes: o?.notes ?? "",
});

const STAMP = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function EquipeCard({
  brmEventId,
  membres,
  org,
  modifiePar,
  modifieLe,
  onOrgChange,
  onInvite,
  onLeave,
}: {
  brmEventId: string;
  membres: EquipeMembre[] | null; // null = pas encore d'équipe
  org: OrgForm;
  modifiePar: string | null;
  modifieLe: string | null;
  onOrgChange: (patch: Partial<OrgForm>) => void;
  onInvite: (userId: string) => Promise<void>;
  onLeave: () => void;
}) {
  const [picker, setPicker] = useState<Candidat[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (k: keyof OrgForm) => (e: { target: { value: string } }) => onOrgChange({ [k]: e.target.value });
  const autres = (membres ?? []).filter((m) => !m.moi);

  async function openPicker() {
    if (picker) return setPicker(null);
    setLoading(true);
    setMsg(null);
    try {
      setPicker(await getCandidats(brmEventId));
    } catch {
      setMsg("Liste des randonneurs indisponible, réessaie.");
    } finally {
      setLoading(false);
    }
  }

  async function add(c: Candidat) {
    setBusy(c.id);
    setMsg(null);
    try {
      await onInvite(c.id);
      setPicker((prev) => prev?.map((x) => (x.id === c.id ? { ...x, dejaEnEquipe: true } : x)) ?? null);
      setMsg(`${c.prenom} fait partie de l'équipe. Il ou elle a reçu une notification.`);
    } catch {
      setMsg(`Impossible d'ajouter ${c.prenom} (déjà dans une autre équipe pour ce brevet ?).`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="dz-card" aria-labelledby="dz-equipe">
      <div className="dz-card-head">
        <span className="dz-card-icon">
          <Users size={18} aria-hidden="true" />
        </span>
        <h2 id="dz-equipe">Équipe et organisation</h2>
        {membres !== null && <Visibility shared names={autres.map((m) => m.prenom)} />}
      </div>

      {membres === null ? (
        <p className="dz-help">
          Tu fais ce brevet avec d'autres ? Invite-les : vous partagez l'organisation (RDV, départ, transport) et les logements que tu
          choisis de rendre communs. Le reste de ton dossier reste privé.
        </p>
      ) : (
        <p className="dz-help">
          Cette section est visible et modifiable par toute l'équipe.
        </p>
      )}

      <div className="dz-team">
        {(membres ?? []).map((m) => (
          <span key={m.id} className="dz-member">
            <Avatar name={m.prenom} avatar={m.avatar} size={30} />
            {m.moi ? "Toi" : m.prenom}
          </span>
        ))}
        <button type="button" className="dz-btn" onClick={openPicker} disabled={loading} aria-expanded={!!picker}>
          <UserPlus size={16} aria-hidden="true" />
          {membres === null ? "Inviter un coéquipier" : "Inviter"}
        </button>
      </div>

      {picker && (
        <ul className="dz-people" aria-label="Randonneurs">
          {picker.length === 0 && <li className="dz-help">Aucun autre randonneur inscrit sur l'appli.</li>}
          {picker.map((c) => (
            <li key={c.id}>
              <Avatar name={c.prenom} avatar={c.avatar} size={32} />
              <span className="dz-people-name">
                {c.prenom}
                {c.surCeBrevet && <small>A choisi ce brevet</small>}
              </span>
              {c.dejaEnEquipe ? (
                <span className="dz-muted">Déjà en équipe</span>
              ) : (
                <button type="button" className="dz-chip" aria-label={`Ajouter ${c.prenom}`} disabled={busy !== null} onClick={() => add(c)}>
                  {busy === c.id ? "Ajout…" : "Ajouter"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {msg && (
        <p role="status" className="dz-help">
          {msg}
        </p>
      )}

      {membres !== null && (
        <>
          <div className="dz-subhead">Rendez-vous la veille</div>
          <div className="dz-grid dz-grid-4">
            <div className="dz-field">
              <label htmlFor="dz-rdv-date">Jour</label>
              <input id="dz-rdv-date" type="date" value={org.rdvDate} onChange={set("rdvDate")} />
            </div>
            <div className="dz-field">
              <label htmlFor="dz-rdv-heure">Heure</label>
              <input id="dz-rdv-heure" type="time" value={org.rdvHeure} onChange={set("rdvHeure")} />
            </div>
            <div className="dz-field dz-span-2">
              <label htmlFor="dz-rdv-lieu">Lieu du RDV</label>
              <input id="dz-rdv-lieu" type="text" maxLength={200} placeholder="Gare, parking, hôtel…" value={org.rdvLieu} onChange={set("rdvLieu")} />
            </div>
          </div>

          <div className="dz-subhead">Départ du brevet</div>
          <div className="dz-grid dz-grid-4">
            <div className="dz-field">
              <label htmlFor="dz-dep-heure">Heure de départ</label>
              <input id="dz-dep-heure" type="time" value={org.departHeure} onChange={set("departHeure")} />
            </div>
            <div className="dz-field dz-span-3">
              <label htmlFor="dz-dep-adresse">Adresse de départ</label>
              <input id="dz-dep-adresse" type="text" maxLength={300} placeholder="Gymnase, salle des fêtes…" value={org.departAdresse} onChange={set("departAdresse")} />
              {org.departAdresse.trim().length > 4 && (
                <span className="dz-links">
                  <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(org.departAdresse.trim())}`} target="_blank" rel="noopener noreferrer">
                    <MapPin size={13} aria-hidden="true" /> Ouvrir dans Maps
                  </a>
                </span>
              )}
            </div>
          </div>

          <div className="dz-field">
            <label htmlFor="dz-transport">Transport / covoiturage</label>
            <input id="dz-transport" type="text" maxLength={500} placeholder="Qui conduit, vélos sur le toit, train…" value={org.transport} onChange={set("transport")} />
          </div>
          <div className="dz-field">
            <label htmlFor="dz-org-notes">Notes communes</label>
            <textarea id="dz-org-notes" rows={2} maxLength={2000} placeholder="Ravitaillement, matériel à partager, rythme prévu…" value={org.notes} onChange={set("notes")} />
          </div>

          <div className="dz-team-foot">
            <span className="dz-muted">{modifiePar && modifieLe ? `Modifié par ${modifiePar} · ${STAMP.format(new Date(modifieLe))}` : ""}</span>
            <button type="button" className="dz-link-danger" onClick={onLeave}>
              <LogOut size={14} aria-hidden="true" /> Quitter l'équipe
            </button>
          </div>
        </>
      )}
    </section>
  );
}
