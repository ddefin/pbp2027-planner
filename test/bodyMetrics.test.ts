import { describe, expect, it } from "vitest";
import { bodyReport } from "../src/lib/bodyMetrics.js";

const now = Date.parse("2026-12-28T12:00:00Z");
const at = (daysAgo: number, weightKg: number) => ({ at: new Date(now - daysAgo * 86_400_000).toISOString(), weightKg });
const fit = (acwr: number, tsb: number) => ({ ctl: 50, atl: 50, tsb, acwr, acute: 400, chronic: 300 });

describe("Poids et charge", () => {
  it("ne dégage aucune tendance avec trop peu de pesées", () => {
    const r = bodyReport([at(1, 75)], null, null, now);
    expect(r.changePct).toBeNull();
    expect(r.insights[0].level).toBe("info");
  });
  it("alerte si le poids chute pendant une forte charge", () => {
    const r = bodyReport([at(1, 73), at(3, 73), at(10, 75), at(20, 75)], fit(1.6, -25), 250, now);
    expect(r.changePct).toBe(-2.7);
    expect(r.insights[0].level).toBe("alerte");
    expect(r.wattsPerKg).toBe(3.42);
  });
  it("signale un poids stable", () => {
    expect(bodyReport([at(1, 75), at(3, 75.2), at(10, 75), at(20, 75)], fit(1, 0), null, now).insights[0].level).toBe("ok");
  });
});
