import { ApiError } from "../api/auth";

// Message quand la demande n'a pas abouti pour une raison technique (réseau, VPN, serveur),
// à ne pas confondre avec un mauvais mot de passe. null = ce n'est pas ce genre d'erreur.
export function connectionError(err: unknown): string | null {
  if (err instanceof ApiError) {
    // 502/503/504 : le NAS répond, mais l'application redémarre ou se met à jour.
    if (err.code === "unknown_error" && err.status >= 502 && err.status <= 504) return "Le site redémarre ou se met à jour. Réessaie dans une minute ou deux.";
    if (err.status >= 500 && err.code === "unknown_error") return "Le serveur a rencontré un problème. Réessaie dans quelques minutes.";
    return null;
  }
  const name = (err as Error | undefined)?.name;
  if (name !== "TypeError" && name !== "TimeoutError") return null;
  if (!navigator.onLine) return "Tu es hors ligne. Vérifie ta connexion internet, puis réessaie.";
  return "Le serveur ne répond pas. Vérifie ta connexion ou coupe ton VPN, puis réessaie.";
}
