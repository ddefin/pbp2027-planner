import { execSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const dbPath = path.resolve(repoRoot, "prisma/test-passkeys.db");
const PASSWORD = "mot-de-passe-de-test-123";
const ORIGIN = "http://localhost";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

let buildServer: typeof import("../src/server.js").buildServer;
let prisma: typeof import("../src/db.js").prisma;

function cleanup() {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix);
}

beforeAll(async () => {
  cleanup();
  process.env.DATABASE_URL = `file:${dbPath}`;
  process.env.MFA_ENCRYPTION_KEY = "f6".repeat(32);
  process.env.COOKIE_SECURE = "false";
  delete process.env.PUBLIC_URL; // domaine déduit de la requête (localhost)
  execSync("npx prisma migrate deploy", { cwd: repoRoot, stdio: "pipe" });
  ({ buildServer } = await import("../src/server.js"));
  ({ prisma } = await import("../src/db.js"));
});

afterAll(async () => {
  await prisma?.$disconnect();
  cleanup();
});

// ---- Appareil logiciel : ce qu'un iPhone ferait avec Face ID ----
function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) =>
    n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error("type CBOR non géré");
}
const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

class FakeAuthenticator {
  key: { privateKey: KeyObject; publicKey: KeyObject } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  credId = randomBytes(16);
  userHandle = "";
  get id() {
    return b64u(this.credId);
  }
  create(options: { challenge: string; user: { id: string } }) {
    this.userHandle = options.user.id;
    const jwk = this.key.publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
    const len = Buffer.from([this.credId.length >> 8, this.credId.length & 255]);
    const authData = Buffer.concat([sha256("localhost"), Buffer.from([0x45]), u32(0), Buffer.alloc(16), len, this.credId, cose]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: ORIGIN, crossOrigin: false }));
    const attestationObject = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ["internal"] },
      clientExtensionResults: {},
    };
  }
  get(challenge: string, counter: number, opts: { flags?: number; userHandle?: string; origin?: string } = {}) {
    const authData = Buffer.concat([sha256("localhost"), Buffer.from([opts.flags ?? 0x05]), u32(counter)]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: opts.origin ?? ORIGIN, crossOrigin: false }));
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientDataJSON)]), this.key.privateKey);
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature), userHandle: opts.userHandle ?? this.userHandle },
      clientExtensionResults: {},
    };
  }
}

describe("Clés d'accès (passkeys)", () => {
  let server: ReturnType<typeof buildServer>;
  const cookieOf = (raw: string | string[] | undefined) => (Array.isArray(raw) ? raw[0] : raw!).split(";")[0];
  const H = { origin: ORIGIN, "user-agent": IPHONE };
  async function account(email: string) {
    await server.inject({ method: "POST", url: "/api/auth/register", payload: { email, password: PASSWORD, prenom: "Test" } });
    return cookieOf((await server.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: PASSWORD } })).headers["set-cookie"]);
  }
  async function enroll(cookie: string, device: FakeAuthenticator) {
    const o = await server.inject({ method: "POST", url: "/api/auth/passkeys/register/options", headers: { ...H, cookie } });
    expect(o.statusCode).toBe(200);
    const options = o.json().options;
    expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
    return server.inject({ method: "POST", url: "/api/auth/passkeys/register/verify", headers: { ...H, cookie }, payload: { response: device.create(options) } });
  }
  async function login(device: FakeAuthenticator, counter: number, opts?: { flags?: number; userHandle?: string }) {
    const o = (await server.inject({ method: "POST", url: "/api/auth/passkeys/login/options", headers: H })).json();
    return {
      flowId: o.flowId as string,
      res: await server.inject({ method: "POST", url: "/api/auth/passkeys/login/verify", headers: H, payload: { flowId: o.flowId, response: device.get(o.options.challenge, counter, opts) } }),
    };
  }

  beforeAll(() => {
    server = buildServer();
  });

  it("enregistre une clé puis se connecte avec, sans mot de passe", async () => {
    const cookie = await account("pk-a@example.com");
    const phone = new FakeAuthenticator();
    expect((await server.inject({ method: "POST", url: "/api/auth/passkeys/register/options", headers: H })).statusCode).toBe(401);

    const reg = await enroll(cookie, phone);
    expect(reg.statusCode).toBe(201);
    expect(reg.json().passkey).toMatchObject({ name: "iPhone" });
    const list = (await server.inject({ method: "GET", url: "/api/auth/passkeys", headers: { cookie } })).json().passkeys;
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("publicKey"); // jamais la clé elle-même
    const notif = await prisma.notification.findFirst({ where: { kind: "securite" } });
    expect(notif?.message).toContain("iPhone");

    const { res, flowId } = await login(phone, 1);
    expect(res.statusCode).toBe(200);
    const session = cookieOf(res.headers["set-cookie"]);
    expect((await server.inject({ method: "GET", url: "/api/auth/session", headers: { cookie: session } })).json().email).toBe("pk-a@example.com");

    // Défi à usage unique : rejouer la même réponse échoue.
    const again = await server.inject({ method: "POST", url: "/api/auth/passkeys/login/verify", headers: H, payload: { flowId, response: phone.get("x", 9) } });
    expect(again.json().error).toBe("challenge_expired");
  });

  it("refuse : signature d'un autre défi, compteur qui recule, sans Face ID, mauvais compte, autre site", async () => {
    const cookie = await account("pk-b@example.com");
    const phone = new FakeAuthenticator();
    await enroll(cookie, phone);
    expect((await login(phone, 5)).res.statusCode).toBe(200);
    expect((await login(phone, 5)).res.statusCode).toBe(401); // compteur non croissant : clé clonée ?
    expect((await login(phone, 6, { flags: 0x01 })).res.statusCode).toBe(401); // présence sans vérification (ni Face ID ni code)
    expect((await login(phone, 7, { userHandle: b64u(Buffer.from("autre-compte")) })).res.statusCode).toBe(401);

    const o = (await server.inject({ method: "POST", url: "/api/auth/passkeys/login/options", headers: H })).json();
    const forged = phone.get("un-autre-defi", 8);
    expect((await server.inject({ method: "POST", url: "/api/auth/passkeys/login/verify", headers: H, payload: { flowId: o.flowId, response: forged } })).statusCode).toBe(401);

    // Signature obtenue par une page pirate (hameçonnage) : son origine est refusée.
    const pirate = { ...H, origin: "https://site-pirate.example" };
    const o2 = (await server.inject({ method: "POST", url: "/api/auth/passkeys/login/options", headers: pirate })).json();
    const r = await server.inject({
      method: "POST",
      url: "/api/auth/passkeys/login/verify",
      headers: pirate,
      payload: { flowId: o2.flowId, response: phone.get(o2.options.challenge, 9, { origin: "https://site-pirate.example" }) },
    });
    expect(r.statusCode).toBe(401);
    expect((await login(phone, 10)).res.statusCode).toBe(200); // et la vraie clé marche toujours
    const stranger = new FakeAuthenticator(); // jamais enregistrée
    stranger.userHandle = b64u(Buffer.from("x"));
    expect((await login(stranger, 1)).res.json().error).toBe("unknown_passkey");
  });

  it("compte suspendu : refusé ; gestion des clés réservée à leur propriétaire", async () => {
    const cookie = await account("pk-c@example.com");
    const other = await account("pk-d@example.com");
    const phone = new FakeAuthenticator();
    const id = (await enroll(cookie, phone)).json().passkey.id as string;

    expect((await server.inject({ method: "PATCH", url: `/api/auth/passkeys/${id}`, headers: { cookie }, payload: { name: "iPhone de David" } })).statusCode).toBe(204);
    expect((await server.inject({ method: "GET", url: "/api/auth/passkeys", headers: { cookie } })).json().passkeys[0].name).toBe("iPhone de David");
    expect((await server.inject({ method: "PATCH", url: `/api/auth/passkeys/${id}`, headers: { cookie: other }, payload: { name: "x" } })).statusCode).toBe(404);
    expect((await server.inject({ method: "DELETE", url: `/api/auth/passkeys/${id}`, headers: { cookie: other } })).statusCode).toBe(404);

    await prisma.user.update({ where: { email: "pk-c@example.com" }, data: { suspendedAt: new Date() } });
    expect((await login(phone, 1)).res.json().error).toBe("account_suspended");
    await prisma.user.update({ where: { email: "pk-c@example.com" }, data: { suspendedAt: null } });

    expect((await server.inject({ method: "DELETE", url: `/api/auth/passkeys/${id}`, headers: { cookie } })).statusCode).toBe(204);
    expect((await login(phone, 2)).res.json().error).toBe("unknown_passkey"); // clé supprimée : inutilisable
  });
});
