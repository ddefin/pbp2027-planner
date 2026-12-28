export interface WeightGoal {
  targetKg: number;
  startKg: number;
  startAt: string;
  weeklyKg: number;
  heightCm: number;
  plannedKg: number;
  reachedOn: string;
  taper: boolean;
  pace: "unknown" | "reached" | "too_fast" | "on_track" | "behind";
  lateForPbp: boolean;
}

export interface WithingsData {
  configured: boolean;
  connected: boolean;
  measures: { at: string; weightKg?: number; fatPct?: number; muscleKg?: number }[];
  report: {
    latestKg: number | null;
    latestAt: string | null;
    weekKg: number | null;
    changePct: number | null;
    wattsPerKg: number | null;
    insights: { level: "ok" | "attention" | "alerte" | "info"; title: string; text: string }[];
  } | null;
  goal: WeightGoal | null;
  error: string | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/withings${path}`, { credentials: "include", ...init });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

export const getWithings = () => request<WithingsData>("");
export const getWithingsConnectUrl = () => request<{ url: string }>("/connect").then((r) => r.url);
export const disconnectWithings = () => request<{ ok: true }>("/disconnect", { method: "POST" });
