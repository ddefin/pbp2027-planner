import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const dbPath = path.resolve(repoRoot, "prisma/test-brm-dossier.db");
const uploadsDir = mkdtempSync(path.join(os.tmpdir(), "brm-dossier-"));

let buildServer: typeof import("../src/server.js").buildServer;
let prisma: typeof import("../src/db.js").prisma;

function cleanupDbFiles() {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const f = dbPath + suffix;
    if (existsSync(f)) rmSync(f);
  }
}

function extractCookie(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error("no set-cookie header in response");
  return raw.split(";")[0];
}

function multipart(filename: string, contentType: string, content: Buffer) {
  const boundary = "----testBoundary" + Date.now();
  const pre = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  const post = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { payload: Buffer.concat([pre, content, post]), contentType: `multipart/form-data; boundary=${boundary}` };
}

const PASSWORD = "mot-de-passe-de-test-123";
const PDF = Buffer.from("%PDF-1.4\n% contenu de test");

// La connexion est limitée à 10 essais / 15 min par IP : les tests partagent donc deux
// comptes (« moi » et « un autre ») au lieu d'en créer un par test. Chaque test travaille
// sur son propre BRM, ce qui suffit à les isoler.
const accounts = new Map<string, Promise<string>>();
function account(server: ReturnType<typeof buildServer>, role: "moi" | "autre") {
  if (!accounts.has(role)) accounts.set(role, registerAndLogin(server, `dossier-${role}-${Date.now()}@example.com`));
  return accounts.get(role)!;
}

async function registerAndLogin(server: ReturnType<typeof buildServer>, email: string) {
  await server.inject({ method: "POST", url: "/api/auth/register", payload: { email, password: PASSWORD, prenom: "Test" } });
  const loginRes = await server.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: PASSWORD } });
  return extractCookie(loginRes.headers["set-cookie"]);
}

describe("API Mon dossier (coffre d'un BRM)", () => {
  let server: ReturnType<typeof buildServer>;

  beforeAll(async () => {
    cleanupDbFiles();
    process.env.DATABASE_URL = `file:${dbPath}`;
    process.env.MFA_ENCRYPTION_KEY = "77".repeat(32);
    process.env.COOKIE_SECURE = "false";
    process.env.UPLOADS_DIR = uploadsDir;
    execSync("npx prisma migrate deploy", { cwd: repoRoot, stdio: "pipe" });

    ({ buildServer } = await import("../src/server.js"));
    ({ prisma } = await import("../src/db.js"));
    server = buildServer();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    cleanupDbFiles();
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  async function createBrm(cookie: string) {
    const res = await server.inject({
      method: "POST",
      url: "/api/brm",
      headers: { cookie },
      payload: { distance: 300, date: "2027-04-10T06:00:00.000Z", lieu: "Rambouillet" },
    });
    expect(res.statusCode).toBe(201);
    return res.json().event.id as string;
  }

  it("refuse l'accès sans session", async () => {
    const res = await server.inject({ method: "GET", url: "/api/brm/inconnu/dossier" });
    expect(res.statusCode).toBe(401);
  });

  it("renvoie un dossier vide puis enregistre inscription et hébergement", async () => {
    const cookie = await account(server, "moi");
    const id = await createBrm(cookie);

    const empty = await server.inject({ method: "GET", url: `/api/brm/${id}/dossier`, headers: { cookie } });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().dossier).toBeNull();

    const put = await server.inject({
      method: "PUT",
      url: `/api/brm/${id}/dossier`,
      headers: { cookie },
      payload: {
        inscriptionStatut: "inscrit",
        inscriptionLien: "https://example.org/inscription",
        hebergementNom: "Hôtel du Port",
        hebergementArrivee: "2027-04-09",
        hebergementDepart: "2027-04-11",
        hebergementNotes: "",
      },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().dossier).toMatchObject({
      inscriptionStatut: "inscrit",
      hebergementNom: "Hôtel du Port",
      hebergementArrivee: "2027-04-09",
      hebergementNotes: null,
    });

    const summary = await server.inject({ method: "GET", url: "/api/brm/dossiers/summary", headers: { cookie } });
    expect(summary.json().dossiers).toEqual([{ brmEventId: id, inscriptionStatut: "inscrit", hasHebergement: true, hebergementCount: 1, fileCount: 0 }]);
  });

  it("refuse un lien non http(s), une date fausse, un départ avant l'arrivée et un statut inconnu", async () => {
    const cookie = await account(server, "moi");
    const id = await createBrm(cookie);
    for (const payload of [
      { inscriptionLien: "javascript:alert(1)" },
      { hebergementArrivee: "2027-13-40" },
      { hebergementArrivee: "2027-04-11", hebergementDepart: "2027-04-09" },
      { inscriptionStatut: "nimporte" },
    ]) {
      const res = await server.inject({ method: "PUT", url: `/api/brm/${id}/dossier`, headers: { cookie }, payload });
      expect(res.statusCode).toBe(400);
    }
  });

  it("le dossier d'un autre compte est introuvable (lecture, écriture, pièces)", async () => {
    const owner = await account(server, "moi");
    const other = await account(server, "autre");
    const id = await createBrm(owner);

    const up = multipart("resa.pdf", "application/pdf", PDF);
    const created = await server.inject({
      method: "POST",
      url: `/api/brm/${id}/dossier/files?kind=hebergement`,
      headers: { cookie: owner, "content-type": up.contentType },
      payload: up.payload,
    });
    expect(created.statusCode).toBe(201);
    const fileId = created.json().file.id as string;

    expect((await server.inject({ method: "GET", url: `/api/brm/${id}/dossier`, headers: { cookie: other } })).statusCode).toBe(404);
    expect((await server.inject({ method: "PUT", url: `/api/brm/${id}/dossier`, headers: { cookie: other }, payload: { hebergementNom: "x" } })).statusCode).toBe(404);
    expect((await server.inject({ method: "GET", url: `/api/brm/${id}/dossier/files/${fileId}`, headers: { cookie: other } })).statusCode).toBe(404);
    expect((await server.inject({ method: "DELETE", url: `/api/brm/${id}/dossier/files/${fileId}`, headers: { cookie: other } })).statusCode).toBe(404);
  });

  it("pièces : ajout, lecture protégée, refus des mauvais fichiers, suppression", async () => {
    const cookie = await account(server, "moi");
    const id = await createBrm(cookie);

    const ok = multipart("../../confirmation.pdf", "application/pdf", PDF);
    const created = await server.inject({
      method: "POST",
      url: `/api/brm/${id}/dossier/files?kind=inscription`,
      headers: { cookie, "content-type": ok.contentType },
      payload: ok.payload,
    });
    expect(created.statusCode).toBe(201);
    const file = created.json().file;
    expect(file.fileName).not.toMatch(/[/\\"]/);

    const read = await server.inject({ method: "GET", url: `/api/brm/${id}/dossier/files/${file.id}`, headers: { cookie } });
    expect(read.statusCode).toBe(200);
    expect(read.rawPayload.equals(PDF)).toBe(true);
    expect(read.headers["x-content-type-options"]).toBe("nosniff");
    expect(read.headers["cache-control"]).toContain("no-store");

    const wrongType = multipart("a.exe", "application/x-msdownload", PDF);
    expect(
      (await server.inject({ method: "POST", url: `/api/brm/${id}/dossier/files?kind=autre`, headers: { cookie, "content-type": wrongType.contentType }, payload: wrongType.payload })).statusCode,
    ).toBe(400);
    const fake = multipart("faux.pdf", "application/pdf", Buffer.from("<html>pas un pdf</html>"));
    expect(
      (await server.inject({ method: "POST", url: `/api/brm/${id}/dossier/files?kind=autre`, headers: { cookie, "content-type": fake.contentType }, payload: fake.payload })).statusCode,
    ).toBe(400);
    const badKind = multipart("a.pdf", "application/pdf", PDF);
    expect(
      (await server.inject({ method: "POST", url: `/api/brm/${id}/dossier/files?kind=zzz`, headers: { cookie, "content-type": badKind.contentType }, payload: badKind.payload })).statusCode,
    ).toBe(400);

    const stored = await prisma.brmDossierFile.findUnique({ where: { id: file.id } });
    const onDisk = path.join(uploadsDir, stored!.filePath);
    expect(existsSync(onDisk)).toBe(true);
    expect((await server.inject({ method: "DELETE", url: `/api/brm/${id}/dossier/files/${file.id}`, headers: { cookie } })).statusCode).toBe(204);
    expect(existsSync(onDisk)).toBe(false);
  });

  it("supprimer le BRM efface ses pièces du disque", async () => {
    const cookie = await account(server, "moi");
    const id = await createBrm(cookie);
    const up = multipart("resa.pdf", "application/pdf", PDF);
    const created = await server.inject({
      method: "POST",
      url: `/api/brm/${id}/dossier/files?kind=autre`,
      headers: { cookie, "content-type": up.contentType },
      payload: up.payload,
    });
    const stored = await prisma.brmDossierFile.findUnique({ where: { id: created.json().file.id } });
    const onDisk = path.join(uploadsDir, stored!.filePath);
    expect(existsSync(onDisk)).toBe(true);

    expect((await server.inject({ method: "DELETE", url: `/api/brm/${id}`, headers: { cookie } })).statusCode).toBe(204);
    expect(existsSync(onDisk)).toBe(false);
    expect(await prisma.brmDossier.findUnique({ where: { brmEventId: id } })).toBeNull();
  });

  it("recherche d'adresse : propositions, coordonnées enregistrées par paire, accès réservé au propriétaire", async () => {
    process.env.GEOCODE_MIN_GAP_MS = "0";
    const owner = await account(server, "moi");
    const other = await account(server, "autre");
    const id = await createBrm(owner);
    const url = `/api/brm/${id}/dossier/hebergement/recherche`;

    const item = { display_name: "Hôtel du Parc, Rambouillet", lat: "48.6431", lon: "1.8312", address: { road: "Rue de la Gare", house_number: "12", postcode: "78120", town: "Rambouillet" } };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify([item]), { status: 200 }))));
    try {
      expect((await server.inject({ method: "GET", url: `${url}?q=Hotel+du+Parc` })).statusCode).toBe(401);
      expect((await server.inject({ method: "GET", url: `${url}?q=Hotel+du+Parc`, headers: { cookie: other } })).statusCode).toBe(404);
      expect((await server.inject({ method: "GET", url: `${url}?q=ab`, headers: { cookie: owner } })).statusCode).toBe(400);

      const res = await server.inject({ method: "GET", url: `${url}?q=Hotel+du+Parc`, headers: { cookie: owner } });
      expect(res.statusCode).toBe(200);
      const [r] = res.json().resultats;
      expect(r).toMatchObject({ adresse: "12 Rue de la Gare, 78120 Rambouillet", lat: 48.6431, lon: 1.8312 });

      const put = (payload: object) => server.inject({ method: "PUT", url: `/api/brm/${id}/dossier`, headers: { cookie: owner }, payload });
      const saved = await put({ hebergementAdresse: r.adresse, hebergementLat: r.lat, hebergementLon: r.lon });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().dossier).toMatchObject({ hebergementLat: 48.6431, hebergementLon: 1.8312 });
      expect((await put({ hebergementLat: 48.6 })).statusCode).toBe(400); // latitude sans longitude
      expect((await put({ hebergementLat: 120, hebergementLon: 1 })).statusCode).toBe(400);
      const cleared = await put({ hebergementLat: null, hebergementLon: null });
      expect(cleared.json().dossier).toMatchObject({ hebergementLat: null, hebergementLon: null });

      vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("", { status: 503 }))));
      expect((await server.inject({ method: "GET", url: `${url}?q=Autre+gite`, headers: { cookie: owner } })).statusCode).toBe(502);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("pré-remplissage : lit un PDF de confirmation, ne l'enregistre pas, refuse une fausse image et un autre compte", async () => {
    const owner = await account(server, "moi");
    const other = await account(server, "autre");
    const id = await createBrm(owner);
    const upload = async (name: string, type: string, content: Buffer) => {
      const up = multipart(name, type, content);
      const r = await server.inject({ method: "POST", url: `/api/brm/${id}/dossier/files?kind=hebergement`, headers: { cookie: owner, "content-type": up.contentType }, payload: up.payload });
      expect(r.statusCode).toBe(201);
      return r.json().file.id as string;
    };
    const pdfId = await upload("resa.pdf", "application/pdf", PDF); // PDF minimal sans texte
    const pngId = await upload("capture.png", "image/png", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]));
    const url = (fid: string) => `/api/brm/${id}/dossier/files/${fid}/analyse`;

    expect((await server.inject({ method: "POST", url: url(pdfId) })).statusCode).toBe(401);
    expect((await server.inject({ method: "POST", url: url(pdfId), headers: { cookie: other } })).statusCode).toBe(404);
    expect([422, 501]).toContain((await server.inject({ method: "POST", url: url(pngId), headers: { cookie: owner } })).statusCode); // fausse image : illisible
    const res = await server.inject({ method: "POST", url: url(pdfId), headers: { cookie: owner } });
    expect([200, 422]).toContain(res.statusCode); // le PDF de test est trop minimal pour garantir un texte
    const d = await server.inject({ method: "GET", url: `/api/brm/${id}/dossier`, headers: { cookie: owner } });
    expect(d.json().dossier.hebergementNom).toBeNull(); // rien n'a été enregistré
  });

  it("dossier d'un BRM du calendrier : réservé à qui l'a choisi, privé, et ses pièces restent liées à lui", async () => {
    const owner = await account(server, "moi");
    const other = await account(server, "autre");
    const catId = "0123456789abcdef";
    const key = `cat-${catId}`;
    const url = `/api/brm/${key}/dossier`;

    // Sans avoir choisi ce BRM : introuvable.
    expect((await server.inject({ method: "GET", url, headers: { cookie: owner } })).statusCode).toBe(404);
    expect((await server.inject({ method: "GET", url: "/api/brm/cat-zzzz/dossier", headers: { cookie: owner } })).statusCode).toBe(404);

    const part = await server.inject({ method: "PUT", url: `/api/brm/catalog/${catId}/participation`, headers: { cookie: owner }, payload: { status: "inscrit" } });
    expect(part.statusCode).toBe(200);

    const empty = await server.inject({ method: "GET", url, headers: { cookie: owner } });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().dossier).toBeNull();

    const saved = await server.inject({ method: "PUT", url, headers: { cookie: owner }, payload: { hebergementNom: "Hôtel du Parc", inscriptionStatut: "inscrit" } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().dossier).toMatchObject({ brmEventId: key, hebergementNom: "Hôtel du Parc" });

    const up = multipart("resa.pdf", "application/pdf", PDF);
    const created = await server.inject({ method: "POST", url: `${url}/files?kind=hebergement`, headers: { cookie: owner, "content-type": up.contentType }, payload: up.payload });
    expect(created.statusCode).toBe(201);
    const fileId = created.json().file.id as string;
    expect((await server.inject({ method: "GET", url: `${url}/files/${fileId}`, headers: { cookie: owner } })).statusCode).toBe(200);

    // Un autre compte, même BRM, même s'il l'a aussi choisi : son dossier est le sien, pas celui d'autrui.
    await server.inject({ method: "PUT", url: `/api/brm/catalog/${catId}/participation`, headers: { cookie: other }, payload: { status: "prevu" } });
    const theirs = await server.inject({ method: "GET", url, headers: { cookie: other } });
    expect(theirs.json().dossier).toBeNull();
    expect((await server.inject({ method: "GET", url: `${url}/files/${fileId}`, headers: { cookie: other } })).statusCode).toBe(404);
    expect((await server.inject({ method: "DELETE", url: `${url}/files/${fileId}`, headers: { cookie: other } })).statusCode).toBe(404);

    // Il apparaît dans le résumé, et reste accessible si on retire son choix.
    const sum = await server.inject({ method: "GET", url: "/api/brm/dossiers/summary", headers: { cookie: owner } });
    expect(sum.json().dossiers.map((d: { brmEventId: string }) => d.brmEventId)).toContain(key);
    await server.inject({ method: "DELETE", url: `/api/brm/catalog/${catId}/participation`, headers: { cookie: owner } });
    expect((await server.inject({ method: "GET", url, headers: { cookie: owner } })).statusCode).toBe(200);
  });

  it("plusieurs logements : ajout, enregistrement, pièces rattachées, suppression sans perte, ancien format", async () => {
    const owner = await account(server, "moi");
    const other = await account(server, "autre");
    const id = await createBrm(owner);
    const base = `/api/brm/${id}/dossier`;
    const add = (cookie: string, libelle?: string) =>
      server.inject({ method: "POST", url: `${base}/hebergements`, headers: { cookie }, payload: libelle ? { libelle } : {} });

    const r1 = await add(owner, "Veille du départ");
    expect(r1.statusCode).toBe(201);
    const h1 = r1.json().hebergementId as string;
    const r2 = await add(owner, "Mi-parcours");
    const h2 = r2.json().hebergementId as string;
    expect(r2.json().dossier.hebergements.map((h: { id: string }) => h.id)).toEqual([h1, h2]);
    expect((await add(other)).statusCode).toBe(404); // pas son BRM

    const put = (payload: object) => server.inject({ method: "PUT", url: base, headers: { cookie: owner }, payload });
    const saved = await put({
      hebergements: [
        { id: h1, libelle: "Veille du départ", nom: "Hôtel de la Gare", arrivee: "2027-04-09", depart: "2027-04-10" },
        { id: h2, libelle: "Mi-parcours", nom: "Gîte des Tilleuls", adresse: "1 rue des Tilleuls, 61400 Mortagne", lat: 48.52, lon: 0.55, arrivee: "2027-04-10", depart: "2027-04-11" },
      ],
    });
    expect(saved.statusCode).toBe(200);
    const d = saved.json().dossier;
    expect(d.hebergements).toHaveLength(2);
    expect(d.hebergements[1]).toMatchObject({ id: h2, nom: "Gîte des Tilleuls", lat: 48.52, arrivee: "2027-04-10" });
    expect(d.hebergementNom).toBe("Hôtel de la Gare"); // compatibilité : premier logement

    // Ordre modifiable, identifiants contrôlés, dates vérifiées pour chaque logement.
    expect((await put({ hebergements: [{ id: h2 }, { id: h1 }] })).json().dossier.hebergements[0].id).toBe(h2);
    expect((await put({ hebergements: [{ id: "inconnu" }] })).statusCode).toBe(400);
    expect((await put({ hebergements: [{ id: h1, arrivee: "2027-04-12", depart: "2027-04-10" }] })).json().error).toBe("invalid_dates");
    expect((await put({ hebergements: [{ id: h1, lat: 48 }] })).json().error).toBe("invalid_coords");

    // Pièce rattachée à la nuit 2 ; impossible de viser le logement d'un autre dossier.
    const up = multipart("gite.pdf", "application/pdf", PDF);
    const f = await server.inject({ method: "POST", url: `${base}/files?kind=hebergement&hebergementId=${h2}`, headers: { cookie: owner, "content-type": up.contentType }, payload: up.payload });
    expect(f.statusCode).toBe(201);
    expect(f.json().file).toMatchObject({ kind: "hebergement", hebergementId: h2 });
    const otherBrm = await createBrm(other);
    const foreign = (await add(other)).statusCode; // 404 : add() vise le BRM de « moi »
    expect(foreign).toBe(404);
    const theirH = (await server.inject({ method: "POST", url: `/api/brm/${otherBrm}/dossier/hebergements`, headers: { cookie: other }, payload: {} })).json().hebergementId;
    const up2 = multipart("x.pdf", "application/pdf", PDF);
    expect((await server.inject({ method: "POST", url: `${base}/files?kind=hebergement&hebergementId=${theirH}`, headers: { cookie: owner, "content-type": up2.contentType }, payload: up2.payload })).statusCode).toBe(404);
    expect((await server.inject({ method: "DELETE", url: `${base}/hebergements/${h2}`, headers: { cookie: other } })).statusCode).toBe(404);

    // Supprimer un logement garde ses pièces (elles passent dans « Autres pièces »).
    const del = await server.inject({ method: "DELETE", url: `${base}/hebergements/${h2}`, headers: { cookie: owner } });
    expect(del.statusCode).toBe(200);
    expect(del.json().dossier.hebergements.map((h: { id: string }) => h.id)).toEqual([h1]);
    expect(del.json().dossier.files[0]).toMatchObject({ id: f.json().file.id, kind: "autre", hebergementId: null });
    expect((await server.inject({ method: "GET", url: `${base}/files/${f.json().file.id}`, headers: { cookie: owner } })).statusCode).toBe(200);

    // Ancien format (un seul hébergement) : écrit dans le premier logement.
    const legacy = await put({ hebergementNom: "Hôtel Central" });
    expect(legacy.json().dossier.hebergements[0]).toMatchObject({ id: h1, nom: "Hôtel Central" });
    expect((await put({ hebergementNom: "X", hebergements: [] })).statusCode).toBe(400);

    // Limite du nombre de logements.
    for (let i = 0; i < 5; i++) await add(owner);
    expect((await add(owner)).statusCode).toBe(409);
  });

  it("équipe d'un brevet : invitation, organisation commune, logement commun et ses pièces, le reste privé", async () => {
    const moi = await account(server, "moi");
    const autre = await account(server, "autre");
    const catId = "fedcba9876543210";
    const key = `cat-${catId}`;
    const get = (cookie: string, url: string) => server.inject({ method: "GET", url, headers: { cookie } });
    const send = (cookie: string, method: "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
      server.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

    await send(moi, "PUT", `/api/brm/catalog/${catId}/participation`, { status: "prevu" });
    expect((await get(moi, `/api/brm/${key}/equipe`)).json().equipe).toBeNull();
    expect((await get(autre, `/api/brm/${key}/dossier`)).statusCode).toBe(404); // pas encore invité

    const candidats = (await get(moi, `/api/brm/${key}/equipe/candidats`)).json().candidats;
    expect(candidats).toHaveLength(1);
    const autreId = candidats[0].id as string;

    const inv = await send(moi, "POST", `/api/brm/${key}/equipe/membres`, { userId: autreId });
    expect(inv.statusCode).toBe(201);
    expect(inv.json().equipe.membres).toHaveLength(2);
    expect((await send(moi, "POST", `/api/brm/${key}/equipe/membres`, { userId: autreId })).statusCode).toBe(409);
    expect((await get(autre, `/api/brm/${key}/dossier`)).statusCode).toBe(200); // l'invité accède à son propre dossier

    // Organisation commune, modifiable par l'invité.
    const org = await send(autre, "PUT", `/api/brm/${key}/equipe`, { rdvDate: "2027-03-06", rdvHeure: "18:30", departAdresse: "Gymnase, 75015 Paris" });
    expect(org.statusCode).toBe(200);
    expect((await get(moi, `/api/brm/${key}/equipe`)).json().equipe).toMatchObject({
      organisation: { rdvDate: "2027-03-06", rdvHeure: "18:30", departAdresse: "Gymnase, 75015 Paris" },
      modifiePar: "Test",
    });
    expect((await send(autre, "PUT", `/api/brm/${key}/equipe`, { rdvHeure: "25:00" })).statusCode).toBe(400);

    // Un logement commun, un logement privé.
    const shared = (await send(moi, "POST", `/api/brm/${key}/dossier/hebergements`, { libelle: "Veille du départ" })).json().hebergementId as string;
    const prive = (await send(moi, "POST", `/api/brm/${key}/dossier/hebergements`, { libelle: "Arrivée" })).json().hebergementId as string;
    const part = await send(moi, "PUT", `/api/brm/${key}/dossier/hebergements/${shared}/partage`, { partage: true });
    expect(part.json().dossier.hebergements[0]).toMatchObject({ id: shared, partage: true });
    expect((await send(autre, "PUT", `/api/brm/${key}/dossier/hebergements/${shared}/partage`, { partage: false })).statusCode).toBe(404);

    const vue = (await get(autre, `/api/brm/${key}/equipe`)).json().equipe;
    expect(vue.hebergements.map((h: { id: string }) => h.id)).toEqual([shared]);
    expect(vue.hebergements[0].proprietaire).toBe("Test");

    // L'invité complète le logement commun ; le propriétaire voit la mise à jour.
    expect((await send(autre, "PUT", `/api/brm/${key}/equipe/hebergements/${shared}`, { nom: "Hôtel commun", arrivee: "2027-03-06" })).statusCode).toBe(200);
    expect((await send(autre, "PUT", `/api/brm/${key}/equipe/hebergements/${shared}`, { depart: "2027-03-01" })).json().error).toBe("invalid_dates");
    expect((await get(moi, `/api/brm/${key}/dossier`)).json().dossier.hebergements[0]).toMatchObject({ nom: "Hôtel commun", arrivee: "2027-03-06" });
    expect((await send(autre, "PUT", `/api/brm/${key}/equipe/hebergements/${prive}`, { nom: "X" })).statusCode).toBe(404);

    // Pièces du logement commun : visibles des deux ; chacun ne retire que les siennes.
    const upload = async (cookie: string, hid: string) => {
      const up = multipart("resa.pdf", "application/pdf", PDF);
      return server.inject({ method: "POST", url: `/api/brm/${key}/dossier/files?kind=hebergement&hebergementId=${hid}`, headers: { cookie, "content-type": up.contentType }, payload: up.payload });
    };
    const fileMoi = (await upload(moi, shared)).json().file.id as string;
    const fileAutre = await upload(autre, shared);
    expect(fileAutre.statusCode).toBe(201);
    expect((await upload(autre, prive)).statusCode).toBe(404);
    expect((await get(autre, `/api/brm/${key}/dossier/files/${fileMoi}`)).statusCode).toBe(200);
    expect((await get(moi, `/api/brm/${key}/dossier`)).json().dossier.files.map((f: { id: string }) => f.id)).toContain(fileAutre.json().file.id);
    expect((await send(autre, "DELETE", `/api/brm/${key}/dossier/files/${fileMoi}`)).statusCode).toBe(403);
    expect((await send(autre, "DELETE", `/api/brm/${key}/dossier/files/${fileAutre.json().file.id}`)).statusCode).toBe(204);

    // Redevenu privé : plus rien de visible pour l'invité.
    await send(moi, "PUT", `/api/brm/${key}/dossier/hebergements/${shared}/partage`, { partage: false });
    expect((await get(autre, `/api/brm/${key}/equipe`)).json().equipe.hebergements).toHaveLength(0);
    expect((await get(autre, `/api/brm/${key}/dossier/files/${fileMoi}`)).statusCode).toBe(404);

    // Quitter : l'invité perd l'accès ; le dernier qui part supprime l'équipe.
    expect((await send(autre, "DELETE", `/api/brm/${key}/equipe/membres/moi`)).statusCode).toBe(204);
    expect((await get(autre, `/api/brm/${key}/equipe`)).statusCode).toBe(404);
    expect((await get(moi, `/api/brm/${key}/equipe`)).json().equipe.membres).toHaveLength(1);
    expect((await send(moi, "DELETE", `/api/brm/${key}/equipe/membres/moi`)).statusCode).toBe(204);
    expect((await get(moi, `/api/brm/${key}/equipe`)).json().equipe).toBeNull();

    // BRM perso : pas d'équipe.
    const perso = await createBrm(moi);
    expect((await get(moi, `/api/brm/${perso}/equipe`)).statusCode).toBe(400);
  });

  it("ouvre une pièce dont le nom contient ’, des accents ou un emoji (plus d'erreur 500)", async () => {
    const owner = await account(server, "moi");
    const id = await createBrm(owner);
    const name = "Confirmation d’hôtel – Rambouillet 🚲.pdf";
    const up = multipart(name, "application/pdf", PDF);
    const created = await server.inject({ method: "POST", url: `/api/brm/${id}/dossier/files?kind=autre`, headers: { cookie: owner, "content-type": up.contentType }, payload: up.payload });
    expect(created.statusCode).toBe(201);
    expect(created.json().file.fileName).toBe(name);
    const res = await server.inject({ method: "GET", url: `/api/brm/${id}/dossier/files/${created.json().file.id}`, headers: { cookie: owner } });
    expect(res.statusCode).toBe(200);
    const cd = String(res.headers["content-disposition"]);
    expect(decodeURIComponent(cd.split("filename*=UTF-8''")[1])).toBe(name);
  });
});
