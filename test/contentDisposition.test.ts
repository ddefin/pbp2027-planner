import { describe, expect, it } from "vitest";
import { contentDisposition } from "../src/lib/contentDisposition.js";

describe("contentDisposition", () => {
  it("garde le vrai nom en UTF-8 et un nom ASCII de secours", () => {
    const h = contentDisposition("inline", "Confirmation d’hôtel – Rambouillet 🚲.pdf");
    expect(h).toMatch(/^inline; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
    expect(h).toContain('filename="Confirmation d_hotel _ Rambouillet __.pdf"');
    const encoded = h.split("filename*=UTF-8''")[1];
    expect(decodeURIComponent(encoded)).toBe("Confirmation d’hôtel – Rambouillet 🚲.pdf");
    expect(/^[\x20-\x7e]*$/.test(h)).toBe(true); // tout l'en-tête est en ASCII : jamais d'erreur 500
  });
  it("neutralise guillemets, retours à la ligne et chemins", () => {
    const h = contentDisposition("attachment", 'a"b\r\nSet-Cookie: x=1/../c.gpx');
    expect(h).not.toMatch(/[\r\n]/);
    expect(h).toContain('filename="a_bSet-Cookie: x=1_.._c.gpx"');
    expect(contentDisposition("inline", "")).toBe(`inline; filename="fichier"; filename*=UTF-8''fichier`);
  });
});
