import { Lock, Users } from "lucide-react";
import { joinNames } from "./utils";

// Étiquette « qui voit quoi » : affichée seulement quand une équipe existe (sinon tout est privé).
export function Visibility({ shared, names, by }: { shared: boolean; names: string[]; by?: string }) {
  if (by) {
    return (
      <span className="dz-vis is-shared" title={`Logement partagé par ${by} : visible et modifiable par l'équipe`}>
        <Users size={12} aria-hidden="true" /> Partagé par {by}
      </span>
    );
  }
  return shared ? (
    <span className="dz-vis is-shared" title={`Visible et modifiable par ${joinNames(names)}`}>
      <Users size={12} aria-hidden="true" /> Partagé avec {joinNames(names)}
    </span>
  ) : (
    <span className="dz-vis is-private" title="Visible de toi seul">
      <Lock size={12} aria-hidden="true" /> Privé
    </span>
  );
}
