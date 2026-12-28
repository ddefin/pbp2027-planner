import type { DayType } from "../lib/menus";

export interface HealthPlan {
  days: { date: string; type: DayType; why: string | null }[];
  advice: { level: "ok" | "attention" | "info"; title: string; text: string };
  hasKey: boolean;
  nights: { date: string; asleep: number }[];
  sleep: { recentAvg: number | null; weekAvg: number | null; spread: number | null; advice: string };
}

async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/api/health-plan${path}`, {
    method,
    credentials: "include",
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? String(res.status));
  return (await res.json()) as T;
}

export const getHealthPlan = () => request<HealthPlan>("");
export const saveGoal = (g: { targetKg: number; heightCm: number; weeklyKg: number }) => request<{ ok: true }>("/goal", "PUT", g);
export const deleteGoal = () => request<{ ok: true }>("/goal", "DELETE");
export const createSleepKey = () => request<{ token: string }>("/sleep-key", "POST").then((r) => r.token);
export const deleteSleep = () => request<{ ok: true }>("/sleep", "DELETE");
