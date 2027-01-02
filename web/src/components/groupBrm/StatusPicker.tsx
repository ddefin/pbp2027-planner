import { Check, Plus, Trash2 } from "lucide-react";
import { CATALOG_STATUS_LABEL, CATALOG_STATUS_OPTIONS, type CatalogStatus } from "../../lib/brmMeta";
import type { AgendaBrevet } from "../../../../src/shared/agenda";
import { Dropdown } from "../nav/Dropdown";
import { AgendaItems } from "./Agenda";

// Mon statut sur un BRM du calendrier : « Choisir » en un geste (= Prévu), puis une
// pastille colorée qui ouvre un seul menu : statut, agenda (si « Inscrit »), retrait.
export function StatusPicker({
  status,
  label,
  agenda,
  onChoose,
  onClear,
}: {
  status: string | null;
  label: string; // ex. « BRM 300 Rennes, 12 avril »
  agenda?: AgendaBrevet; // brevet à venir, proposé à l'agenda une fois inscrit
  onChoose: (status: string) => void;
  onClear: () => void;
}) {
  if (!status) {
    return (
      <button type="button" className="gb-choose" onClick={() => onChoose("prevu")} aria-label={`Choisir : ${label}`}>
        <Plus size={15} aria-hidden="true" /> Choisir
      </button>
    );
  }
  const current = CATALOG_STATUS_LABEL[status as CatalogStatus] ?? status;
  return (
    <Dropdown className="gb-status-dd" buttonClassName={`gb-status is-${status}`} label={`Mon statut : ${current}, ${label}`} trigger={current}>
      {(close) => (
        <>
          <div role="group" aria-label="Mon statut">
            {CATALOG_STATUS_OPTIONS.map((s) => (
              <button
                key={s}
                type="button"
                role="menuitemradio"
                aria-checked={s === status}
                className="app-dd-item"
                onClick={() => {
                  if (s !== status) onChoose(s);
                  close(true);
                }}
              >
                <Check size={16} aria-hidden="true" style={{ visibility: s === status ? "visible" : "hidden" }} /> {CATALOG_STATUS_LABEL[s]}
              </button>
            ))}
          </div>
          {status === "inscrit" && agenda && (
            <>
              <div className="app-dd-sep" role="separator" />
              <div role="group" aria-label="Ajouter à mon agenda">
                <div className="app-dd-group" aria-hidden="true">Ajouter à mon agenda</div>
                <AgendaItems event={agenda} close={() => close()} />
              </div>
            </>
          )}
          <div className="app-dd-sep" role="separator" />
          <button type="button" role="menuitem" className="app-dd-item is-danger" onClick={() => { close(); onClear(); }}>
            <Trash2 size={16} aria-hidden="true" /> Retirer ce BRM
          </button>
        </>
      )}
    </Dropdown>
  );
}
