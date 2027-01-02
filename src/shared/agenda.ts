// Un brevet dans un agenda : journées entières, car l'heure de départ n'est pas dans le
// calendrier ACP. Partagé par le fichier .ics (serveur) et le lien Google (navigateur).
export interface AgendaBrevet {
  id: string;
  date: string; // yyyy-mm-dd
  distance: number;
  ville: string;
  departement?: string;
  club?: string;
  siteWeb?: string;
  denivele?: number;
}

// Jours occupés d'après le délai officiel (400 : 27 h, 600 : 40 h, 1000 : 75 h).
export const agendaDays = (distance: number) => (distance >= 1000 ? 4 : distance >= 400 ? 2 : 1);

export function agendaDates(b: AgendaBrevet): { start: string; end: string } {
  const end = new Date(`${b.date}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + agendaDays(b.distance)); // fin exclue, comme le veut le format
  const compact = (iso: string) => iso.slice(0, 10).replace(/-/g, "");
  return { start: compact(b.date), end: compact(end.toISOString()) };
}

export const agendaTitle = (b: AgendaBrevet) => `BRM ${b.distance} · ${b.ville}`;
export const agendaPlace = (b: AgendaBrevet) => [b.ville, b.departement, "France"].filter(Boolean).join(", ");

export function agendaText(b: AgendaBrevet): string {
  return [
    b.club ? `Organisateur : ${b.club}` : "",
    b.denivele ? `Dénivelé annoncé : ${b.denivele} m` : "",
    /^https?:\/\//.test(b.siteWeb ?? "") ? `Site : ${b.siteWeb}` : "",
    "Heure et lieu de départ : à vérifier auprès de l'organisateur.",
  ].filter(Boolean).join("\n");
}
