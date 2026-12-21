import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractPdfText, parseBooking, parseDate, PdfTextError } from "../src/lib/bookingExtract.js";

describe("parseDate", () => {
  it("lit les formats courants", () => {
    expect(parseDate("9 avril 2027")).toBe("2027-04-09");
    expect(parseDate("11/04/2027")).toBe("2027-04-11");
    expect(parseDate("2027-04-11")).toBe("2027-04-11");
    expect(parseDate("April 9, 2027")).toBe("2027-04-09");
    expect(parseDate("9 de abril de 2027")).toBe("2027-04-09");
    expect(parseDate("31/02/2027")).toBeNull();
    expect(parseDate("rien")).toBeNull();
  });
});

describe("parseBooking", () => {
  it("ne mélange pas arrivée et départ sur des lignes voisines", () => {
    const r = parseBooking("Arrivée : 9 avril 2027 (dès 15h)\nDépart : 11/04/2027\n");
    expect(r).toMatchObject({ hebergementArrivee: "2027-04-09", hebergementDepart: "2027-04-11" });
  });
  it("lit une confirmation en anglais", () => {
    const r = parseBooking("Booking number: 5512.334.771\nProperty name\nHotel Rambouillet Centre\nAddress: 3 Place Félix Faure, 78120 Rambouillet\nCheck-in: April 9, 2027\nCheck-out: April 10, 2027\nFree cancellation until April 1, 2027.");
    expect(r).toMatchObject({ hebergementNom: "Hotel Rambouillet Centre", hebergementArrivee: "2027-04-09", hebergementDepart: "2027-04-10" });
    expect(r.hebergementAdresse).toContain("78120 Rambouillet");
    expect(r.hebergementAnnulation).toMatch(/Free cancellation/);
  });
  it("laisse vide ce qu'il ne reconnaît pas et refuse un départ avant l'arrivée", () => {
    expect(parseBooking("Merci de votre visite")).toEqual({});
    expect(parseBooking("Arrivée : 12/04/2027\nDépart : 10/04/2027")).not.toHaveProperty("hebergementDepart");
  });
  it("ignore une référence sans chiffre", () => {
    expect(parseBooking("Référence : CONFIRMATION")).not.toHaveProperty("hebergementRef");
  });
});

describe("extractPdfText", () => {
  it("lit un vrai PDF et rejette un faux", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "pdf-"));
    const txt = path.join(dir, "a.txt");
    writeFileSync(txt, "Numéro de confirmation : 998877665\nArrivée : 9 avril 2027\n");
    try {
      execFileSync("libreoffice", ["--headless", "--convert-to", "pdf", "--outdir", dir, txt], { stdio: "pipe", timeout: 60000 });
    } catch {
      return; // LibreOffice absent : on ne teste que le cas d'erreur ci-dessous
    }
    const text = await extractPdfText(readFileSync(path.join(dir, "a.pdf")));
    expect(parseBooking(text)).toMatchObject({ hebergementRef: "998877665", hebergementArrivee: "2027-04-09" });
  }, 70000);
  it("signale un PDF illisible", async () => {
    await expect(extractPdfText(Buffer.from("pas un pdf"))).rejects.toBeInstanceOf(PdfTextError);
  });
});
