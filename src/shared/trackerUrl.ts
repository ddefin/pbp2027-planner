// Lien de partage du tracker GPS, créé dans l'admin de lameteoducyclo.fr. AUCUN import :
// partagé par le serveur et le frontend, comme roadbookCalc.ts.
export function isTrackerUrl(v: string): boolean {
  return /^https:\/\/(www\.)?lameteoducyclo\.fr\/suivi\.html#c=[\w-]{16,64}$/.test(v);
}
