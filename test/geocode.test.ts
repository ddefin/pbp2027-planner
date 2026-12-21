import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.GEOCODE_MIN_GAP_MS = "0";
const { searchPlaces, toSuggestion, GeocodeError, _resetGeocodeForTests } = await import("../src/lib/geocode.js");

const ITEM = {
  display_name: "Hôtel du Parc, 12, Rue de la Gare, Rambouillet, Yvelines, France",
  lat: "48.6431",
  lon: "1.8312",
  address: { house_number: "12", road: "Rue de la Gare", postcode: "78120", town: "Rambouillet" },
};

function ok(body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
}

describe("geocode", () => {
  beforeEach(() => _resetGeocodeForTests());
  afterEach(() => vi.unstubAllGlobals());

  it("formate une adresse lisible et garde les coordonnées", () => {
    expect(toSuggestion(ITEM)).toMatchObject({ adresse: "12 Rue de la Gare, 78120 Rambouillet", lat: 48.6431, lon: 1.8312 });
  });

  it("rejette les coordonnées invalides", () => {
    expect(toSuggestion({ ...ITEM, lat: "abc" })).toBeNull();
    expect(toSuggestion({ ...ITEM, lat: "91" })).toBeNull();
  });

  it("cherche près de la ville du BRM, avec un User-Agent, et met en cache", async () => {
    const f = vi.fn(() => ok([ITEM, ITEM]));
    vi.stubGlobal("fetch", f);
    const r = await searchPlaces("Hôtel du Parc", "Rambouillet");
    expect(r).toHaveLength(1); // doublon écarté
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(decodeURIComponent(url.replace(/\+/g, " "))).toContain("q=Hôtel du Parc, Rambouillet");
    expect((init.headers as Record<string, string>)["user-agent"]).toMatch(/pbp2027-planner/);
    await searchPlaces("hôtel du parc", "rambouillet");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("réessaie sans la ville si rien n'est trouvé", async () => {
    const f = vi.fn().mockImplementationOnce(() => ok([])).mockImplementationOnce(() => ok([ITEM]));
    vi.stubGlobal("fetch", f);
    expect(await searchPlaces("Gîte des Tilleuls", "Mortagne")).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("signale une erreur serveur ou réseau par GeocodeError", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("", { status: 503 }))));
    await expect(searchPlaces("x y z", null)).rejects.toBeInstanceOf(GeocodeError);
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("boom"))));
    await expect(searchPlaces("autre nom", null)).rejects.toBeInstanceOf(GeocodeError);
  });
});
