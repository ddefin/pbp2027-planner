import { describe, expect, it } from "vitest";
import { dailyAdvice, goalProblem, goalStatus, parseSleep, planDays, sleepReport } from "../src/lib/healthPlan.js";

const goal = { targetKg: 76, startKg: 83.6, weeklyKg: 0.3, startAt: new Date("2026-12-28T12:00:00Z") };

describe("objectif de poids", () => {
  it("refuse une cible trop basse ou au-dessus du poids actuel", () => {
    expect(goalProblem(55, 83, 180)).toBe("too_low");
    expect(goalProblem(90, 83, 180)).toBe("above_current");
    expect(goalProblem(76, 83.6, 180, 0.5)).toBeNull();
    expect(goalProblem(55, 60, 160, 0.5)).toBe("rate_too_high");
  });
  it("suit la courbe et signale une baisse trop rapide", () => {
    const now = Date.parse("2027-01-25T12:00:00Z"); // 4 semaines
    expect(goalStatus(goal, 82.4, now)).toMatchObject({ plannedKg: 82.4, pace: "on_track", taper: false, lateForPbp: false });
    expect(goalStatus(goal, 80, now).pace).toBe("too_fast");
    expect(goalStatus(goal, 83.5, now).pace).toBe("behind");
  });
});

describe("sommeil", () => {
  it("ignore « au lit » et « éveil » et fusionne les chevauchements", () => {
    const samples = [
      "2027-01-01T23:00:00+01:00;2027-01-02T07:00:00+01:00;Au lit",
      "2027-01-01T23:30:00+01:00;2027-01-02T03:00:00+01:00;Profond",
      "2027-01-02T02:00:00+01:00;2027-01-02T06:30:00+01:00;Core",
      "2027-01-02T06:30:00+01:00;2027-01-02T06:45:00+01:00;Éveil",
    ].join("\n");
    expect(parseSleep(samples)).toEqual({ date: "2027-01-02", asleep: 420 });
    expect(parseSleep("n'importe quoi")).toBeNull();
  });
  it("conseille d'alléger après des nuits courtes", () => {
    const now = Date.parse("2027-01-05T08:00:00Z");
    const r = sleepReport([{ date: "2027-01-05", asleep: 330 }, { date: "2027-01-04", asleep: 360 }], now);
    expect(r.recentAvg).toBe(345);
    expect(r.advice).toContain("allège");
  });
});

describe("programme des 7 jours", () => {
  const ride = (d: string, h: number) => ({ startLocal: new Date(`${d}T09:00:00Z`), movingSec: h * 3600 });
  it("place les brevets, la récupération et les sorties habituelles", () => {
    const sundays = ["2027-02-21", "2027-02-14", "2027-02-07"].map((d) => ride(d, 3));
    const days = planDays("2027-02-26", [{ date: "2027-03-02", distance: 200 }], sundays); // vendredi
    expect(days.map((d) => d.type)).toEqual(["repos", "repos", "longue", "repos", "brevet", "recup", "repos"]);
  });
  it("compte deux jours pour un 600", () => {
    const days = planDays("2027-05-01", [{ date: "2027-05-01", distance: 600 }], []);
    expect(days.slice(0, 3).map((d) => d.type)).toEqual(["brevet", "brevet", "recup"]);
  });
  it("donne la priorité au repos quand sommeil et fatigue s'additionnent", () => {
    expect(dailyAdvice("courte", 340, -25).title).toBe("Lève le pied");
    expect(dailyAdvice("brevet", 340, 0).text).toContain("somnolence");
  });
});
