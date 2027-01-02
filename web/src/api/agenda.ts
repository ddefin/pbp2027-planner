async function request(method: "GET" | "POST" | "DELETE"): Promise<string | null> {
  const res = await fetch("/api/agenda", { method, credentials: "include" });
  if (!res.ok) throw new Error(String(res.status));
  return ((await res.json()) as { path: string | null }).path;
}
export const getAgendaFeed = () => request("GET");
export const createAgendaFeed = () => request("POST");
export const deleteAgendaFeed = () => request("DELETE");
