// Recherche d'adresse d'un hébergement à partir de son nom (OpenStreetMap / Nominatim).
//
// Respecte la politique d'usage de Nominatim : une requête par seconde au plus, un
// User-Agent qui identifie l'application, pas d'autocomplétion à chaque frappe (la recherche
// ne part que sur clic) et des résultats gardés en cache. Aucune donnée sur l'utilisateur
// n'est envoyée : seulement le texte cherché et la ville du BRM.

const SEARCH_URL = process.env.NOMINATIM_URL || "https://nominatim.openstreetmap.org/search";
const USER_AGENT = "pbp2027-planner/1.0 (suivi de groupe cycliste, recherche d'hébergement)";
const FETCH_TIMEOUT_MS = 7000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 300;
const MAX_RESULTS = 5;

export interface PlaceSuggestion {
  /** Libellé complet fourni par OpenStreetMap (pour reconnaître le bon résultat). */
  label: string;
  /** Adresse prête à remplir : « 12 rue de la Gare, 78120 Rambouillet ». */
  adresse: string;
  lat: number;
  lon: number;
}

export class GeocodeError extends Error {}

const cache = new Map<string, { expiresAt: number; data: PlaceSuggestion[] }>();
let lastCallAt = 0;
let queue: Promise<unknown> = Promise.resolve();

// Écart minimal entre deux appels sortants, lu à chaque appel (les tests le mettent à 0).
function minGapMs(): number {
  const v = Number(process.env.GEOCODE_MIN_GAP_MS);
  return Number.isFinite(v) && v >= 0 && process.env.GEOCODE_MIN_GAP_MS !== undefined ? v : 1100;
}

// Les appels sont mis à la file : même si plusieurs personnes cherchent en même temps,
// Nominatim ne reçoit jamais plus d'une requête par seconde de notre serveur.
function throttled<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastCallAt + minGapMs() - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await task();
    } finally {
      lastCallAt = Date.now();
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

interface NominatimItem {
  display_name?: string;
  lat?: string;
  lon?: string;
  address?: Record<string, string | undefined>;
}

export function toSuggestion(item: NominatimItem): PlaceSuggestion | null {
  const lat = Number.parseFloat(item.lat ?? "");
  const lon = Number.parseFloat(item.lon ?? "");
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;

  const a = item.address ?? {};
  const street = [a.house_number, a.road ?? a.pedestrian ?? a.footway].filter(Boolean).join(" ");
  const town = a.city ?? a.town ?? a.village ?? a.municipality ?? a.hamlet;
  const locality = [a.postcode, town].filter(Boolean).join(" ");
  const label = (item.display_name ?? "").trim().slice(0, 300);
  const adresse = [street, locality].filter(Boolean).join(", ") || label;
  if (!adresse) return null;
  return { label: label || adresse, adresse: adresse.slice(0, 300), lat, lon };
}

async function nominatim(q: string): Promise<PlaceSuggestion[]> {
  const url = `${SEARCH_URL}?${new URLSearchParams({
    q,
    format: "jsonv2",
    addressdetails: "1",
    limit: String(MAX_RESULTS),
    "accept-language": "fr",
  })}`;
  return throttled(async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: controller.signal, headers: { "user-agent": USER_AGENT, accept: "application/json" } });
      if (!res.ok) throw new GeocodeError(`Nominatim HTTP ${res.status}`);
      const body = (await res.json()) as unknown;
      if (!Array.isArray(body)) throw new GeocodeError("réponse inattendue");
      const seen = new Set<string>();
      const out: PlaceSuggestion[] = [];
      for (const item of body as NominatimItem[]) {
        const s = toSuggestion(item);
        if (!s) continue;
        const key = `${s.adresse}|${s.lat.toFixed(4)}|${s.lon.toFixed(4)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(s);
      }
      return out;
    } catch (e) {
      if (e instanceof GeocodeError) throw e;
      throw new GeocodeError(e instanceof Error ? e.message : "échec de la recherche");
    } finally {
      clearTimeout(timeout);
    }
  });
}

/**
 * Cherche un lieu par son nom. `near` (ville du BRM) restreint d'abord la recherche ; sans
 * résultat, on réessaie sans elle (un hébergement peut être dans la commune voisine).
 */
export async function searchPlaces(query: string, near?: string | null): Promise<PlaceSuggestion[]> {
  const q = query.trim();
  const n = near?.trim() || "";
  const key = `${q.toLowerCase()}|${n.toLowerCase()}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) return hit.data;

  let results = n ? await nominatim(`${q}, ${n}`) : await nominatim(q);
  if (results.length === 0 && n) results = await nominatim(q);

  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { expiresAt: now + CACHE_TTL_MS, data: results });
  return results;
}

export function _resetGeocodeForTests() {
  cache.clear();
  lastCallAt = 0;
}
