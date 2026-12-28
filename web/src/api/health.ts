export interface HealthPlan {
  goal: { targetKg: number; startKg: number; weeklyKg: number; heightCm: number } | null;
  hasKey: boolean;
  nights: { date: string; asleep: number }[];
  sleep: { recentAvg: number | null; weekAvg: number | null; spread: number | null; advice: string };
}

export interface GoalStatus {
  plannedKg: number;
  reachedOn: string;
  taper: boolean;
  pace: "unknown" | "reached" | "too_fast" | "on_track" | "behind";
  lateForPbp: boolean;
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
export const getGoalStatus = (weekKg: number | null) => request<{ status: GoalStatus | null }>(`/status${weekKg ? `?weekKg=${weekKg}` : ""}`).then((r) => r.status);
export const saveGoal = (g: { targetKg: number; heightCm: number; weeklyKg: number }) => request("/goal", "PUT", g);
export const deleteGoal = () => request("/goal", "DELETE");
export const createSleepKey = () => request<{ token: string }>("/sleep-key", "POST").then((r) => r.token);
export const deleteSleep = () => request("/sleep", "DELETE");
