// Ce que CET appareil retient pour faciliter la connexion : qui s'y est connecté (e-mail et
// prénom, jamais le mot de passe) et si une clé d'accès y a déjà servi. Reste dans le
// navigateur, effacé par « Ce n'est pas toi ? ».
const WHO = "pbp.lastUser";
const PASSKEY = "pbp.passkeyUsed";
const LATER = "pbp.passkeyLater";
const LATER_MS = 30 * 24 * 60 * 60 * 1000;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* navigation privée : on s'en passe */
  }
}

export interface LastUser {
  email: string;
  prenom: string;
}

export function lastUser(): LastUser | null {
  try {
    const v = JSON.parse(read(WHO) ?? "null");
    return v && typeof v.email === "string" && typeof v.prenom === "string" ? { email: v.email, prenom: v.prenom } : null;
  } catch {
    return null;
  }
}

export function rememberUser(u: LastUser) {
  const before = lastUser();
  // Un autre compte sur le même appareil : la clé d'accès retenue n'était pas la sienne.
  if (before && before.email !== u.email) forgetDevice();
  write(WHO, JSON.stringify({ email: u.email, prenom: u.prenom }));
}

export function forgetDevice() {
  for (const k of [WHO, PASSKEY, LATER]) write(k, null);
}

export const passkeyUsedHere = () => read(PASSKEY) === "1";
export const setPasskeyUsedHere = (used: boolean) => write(PASSKEY, used ? "1" : null);

export const passkeyOfferPostponed = () => Date.now() - Number(read(LATER) ?? 0) < LATER_MS;
export const postponePasskeyOffer = () => write(LATER, String(Date.now()));

// Le nom que chacun connaît sur son appareil.
export function biometryName(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): string {
  if (/iPhone|iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return "Face ID / Touch ID";
  if (/Macintosh/.test(ua)) return "Touch ID";
  if (/Android/.test(ua)) return "l'empreinte ou le visage";
  if (/Windows/.test(ua)) return "Windows Hello";
  return "une clé d'accès";
}
