// Données de test pour l'audit d'accessibilité (scripts/a11y-audit.mjs) : deux comptes, un BRM,
// un brevet du calendrier avec équipe et logement, messages, notifications, tracé PBP, webhook.
// Serveur LOCAL et base de TEST uniquement (DATABASE_URL et BASE doivent viser le même serveur).
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const base = process.env.BASE ?? "http://localhost:3001";
if (!/localhost|127\.0\.0\.1/.test(base)) throw new Error("Ce script est fait pour un serveur local de test.");
const prisma = new PrismaClient();
// Même compte que scripts/demo-live.ts (à lancer AVANT) : il possède déjà un roadbook en cours.
const rider = JSON.parse(readFileSync("docs/examples/live-demo.json", "utf8")).rider as { prenom: string; email: string; password: string };

async function api(path: string, cookie = "", method = "GET", body?: unknown) {
  const form = body instanceof FormData;
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { cookie, ...(body && !form ? { "content-type": "application/json" } : {}) },
    body: form ? (body as FormData) : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) console.warn(`! ${method} ${path} → ${res.status} ${text.slice(0, 160)}`);
  return { ok: res.ok, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0], json: text ? JSON.parse(text) : null };
}

async function account(email: string, prenom: string) {
  const PASSWORD = rider.password;
  await api("/auth/register", "", "POST", { email, password: PASSWORD, prenom });
  const { cookie } = await api("/auth/login", "", "POST", { email, password: PASSWORD });
  return { cookie, user: await prisma.user.findUniqueOrThrow({ where: { email } }) };
}

const a = await account(rider.email, rider.prenom);
const b = await account("audit2@example.com", "Pascal");
await prisma.user.update({ where: { id: a.user.id }, data: { isAdmin: true } });

for (const [i, text] of ["Bonjour, qui vient dimanche ?", "Moi ! Départ 8 h.", "Parfait, à dimanche."].entries())
  await prisma.groupMessage.create({ data: { userId: i % 2 ? a.user.id : b.user.id, text } });
for (const m of ["Pascal t'a ajouté à son équipe.", "Ton statut est maintenant : inscrit."])
  await prisma.notification.create({ data: { userId: a.user.id, kind: "test", message: m } });

const brm = await api("/brm", a.cookie, "POST", { distance: 200, date: "2027-03-07T00:00:00.000Z", lieu: "Paris" });
const gpx = () => new Blob([readFileSync("test/fixtures/sample.gpx")], { type: "application/gpx+xml" });
const file = (fields: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  f.append("file", gpx(), "parcours.gpx");
  return f;
};
if (brm.ok) await api(`/brm/${brm.json.event?.id ?? brm.json.id}/parcours/upload`, a.cookie, "POST", file());
await api("/pbp/routes", a.cookie, "POST", file({ kind: "provisoire", label: "Tracé provisoire" }));
await api("/webhooks", a.cookie, "POST", { url: "https://example.com/hook", format: "generic", events: ["meteo.vent_fort"] });

const catalog = await api("/brm/catalog", a.cookie);
const ev = catalog.json?.events?.find((e: { date: string }) => e.date > new Date().toISOString().slice(0, 10));
if (ev) {
  const key = `/brm/cat-${ev.id}`;
  await api(`/brm/catalog/${ev.id}/participation`, a.cookie, "PUT", { status: "inscrit" });
  await api(`/brm/catalog/${ev.id}/participation`, b.cookie, "PUT", { status: "prevu" });
  await api(`${key}/equipe/membres`, a.cookie, "POST", { userId: b.user.id });
  await api(`${key}/dossier/hebergements`, a.cookie, "POST", { libelle: "Veille du départ" });
}
const rb = await prisma.roadbook.findFirst({ where: { userId: a.user.id } });
console.log(`EMAIL=${rider.email}\nPASSWORD=${rider.password}\nADMIN=1\nUSER_ID=${b.user.id}`);
if (rb) console.log(`ROADBOOK=${rb.id}\nSHARE=${rb.shareToken}`);
if (brm.ok) console.log(`BRM=${brm.json.event?.id ?? brm.json.id}`);
if (ev) console.log(`CATALOG=cat-${ev.id}`);
await prisma.$disconnect();
