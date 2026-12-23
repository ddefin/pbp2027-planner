import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { prisma } from "../db.js";
import { config } from "../config.js";
import { createSession, getSessionUser } from "../lib/session.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { logAuthEvent } from "../lib/authEvents.js";
import { notifyUser } from "../lib/notify.js";

// Connexion par clé d'accès (WebAuthn / passkey) : Face ID, Touch ID, empreinte, code de
// l'appareil. La clé privée reste sur l'appareil ; le serveur ne garde que la clé publique
// et vérifie une signature à chaque connexion. Vérification de l'utilisateur OBLIGATOIRE
// (biométrie ou code) : une clé d'accès remplace le mot de passe, elle doit valoir autant.

const RP_NAME = "PBP 2027";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_PASSKEYS = 10;

// Défis en cours (un serveur, une instance) : usage unique, 5 minutes.
const challenges = new Map<string, { challenge: string; expires: number }>();
function putChallenge(key: string, challenge: string) {
  const now = Date.now();
  for (const [k, v] of challenges) if (v.expires < now) challenges.delete(k);
  challenges.set(key, { challenge, expires: now + CHALLENGE_TTL_MS });
}
function takeChallenge(key: string): string | null {
  const c = challenges.get(key);
  challenges.delete(key);
  return c && c.expires > Date.now() ? c.challenge : null;
}

// Site qui « possède » les clés : le domaine public (PUBLIC_URL), sinon celui de la requête.
// L'origine envoyée par le navigateur est acceptée seulement si c'est le même domaine.
export function relyingParty(request: FastifyRequest): { rpID: string; origins: string[] } {
  if (config.publicUrl) {
    const u = new URL(config.publicUrl);
    return { rpID: u.hostname, origins: [u.origin] };
  }
  const rpID = request.hostname.replace(/:\d+$/, "");
  const origins = new Set([`${request.protocol}://${request.host}`]);
  const sent = request.headers.origin;
  if (sent) {
    try {
      if (new URL(sent).hostname === rpID) origins.add(sent);
    } catch {
      // en-tête Origin illisible : ignoré
    }
  }
  return { rpID, origins: [...origins] };
}

// Nom lisible de l'appareil, d'après le navigateur (modifiable ensuite).
export function deviceName(ua: string | undefined): string {
  const s = ua ?? "";
  const device = /iPhone/.test(s)
    ? "iPhone"
    : /iPad/.test(s)
      ? "iPad"
      : /Android/.test(s)
        ? "Android"
        : /Macintosh|Mac OS X/.test(s)
          ? "Mac"
          : /Windows/.test(s)
            ? "Windows"
            : /Linux/.test(s)
              ? "Linux"
              : "Appareil";
  const browser = /Edg\//.test(s) ? "Edge" : /Firefox\//.test(s) ? "Firefox" : /Chrome\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : null;
  return browser && !["iPhone", "iPad"].includes(device) ? `${device} (${browser})` : device;
}

const nameSchema = z.string().trim().min(1).max(60);

function serialize(p: { id: string; name: string; createdAt: Date; lastUsedAt: Date | null; backedUp: boolean }) {
  return { id: p.id, name: p.name, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null, synced: p.backedUp };
}

export async function passkeyRoutes(app: FastifyInstance) {
  // ---- Enregistrer une clé sur cet appareil (connecté) ----
  app.post("/auth/passkeys/register/options", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    if (!checkRateLimit(`passkey-reg:${user.id}`, 10, 10 * 60 * 1000).allowed) return reply.code(429).send({ error: "too_many_requests" });

    const existing = await prisma.passkey.findMany({ where: { userId: user.id }, select: { credentialId: true, transports: true } });
    if (existing.length >= MAX_PASSKEYS) return reply.code(409).send({ error: "too_many_passkeys" });

    const { rpID } = relyingParty(request);
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID,
      userName: user.email,
      userDisplayName: user.prenom,
      userID: new TextEncoder().encode(user.id),
      attestationType: "none",
      excludeCredentials: existing.map((p) => ({ id: p.credentialId, transports: p.transports ? JSON.parse(p.transports) : undefined })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    putChallenge(`reg:${user.id}`, options.challenge);
    return reply.send({ options });
  });

  app.post("/auth/passkeys/register/verify", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    const body = z.object({ response: z.record(z.string(), z.unknown()), name: nameSchema.optional() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_input" });

    const expectedChallenge = takeChallenge(`reg:${user.id}`);
    if (!expectedChallenge) return reply.code(400).send({ error: "challenge_expired" });

    const { rpID, origins } = relyingParty(request);
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: body.data.response as unknown as RegistrationResponseJSON,
        expectedChallenge,
        expectedOrigin: origins,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
    } catch {
      return reply.code(400).send({ error: "verification_failed" });
    }
    if (!verification.verified) return reply.code(400).send({ error: "verification_failed" });

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    if (await prisma.passkey.findUnique({ where: { credentialId: credential.id } })) return reply.code(409).send({ error: "already_registered" });

    const name = body.data.name ?? deviceName(request.headers["user-agent"]);
    const created = await prisma.passkey.create({
      data: {
        userId: user.id,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports ? JSON.stringify(credential.transports) : null,
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        name,
      },
    });
    await logAuthEvent(user.email, "passkey_added", name);
    // Alerte de sécurité : si ce n'était pas toi, tu le vois tout de suite.
    void notifyUser(user.id, "securite", `Une clé d'accès a été ajoutée à ton compte (${name}). Si ce n'est pas toi, supprime-la dans « Mon profil ».`, "/profil").catch(() => undefined);
    return reply.code(201).send({ passkey: serialize(created) });
  });

  // ---- Connexion par clé d'accès ----
  app.post("/auth/passkeys/login/options", async (request, reply) => {
    if (!checkRateLimit(`passkey-login:${request.ip}`, 30, 15 * 60 * 1000).allowed) return reply.code(429).send({ error: "too_many_requests" });
    const { rpID } = relyingParty(request);
    // Pas de liste de clés : l'appareil propose lui-même les comptes qu'il connaît.
    const options = await generateAuthenticationOptions({ rpID, userVerification: "required" });
    const flowId = randomBytes(18).toString("base64url");
    putChallenge(`auth:${flowId}`, options.challenge);
    return reply.send({ options, flowId });
  });

  app.post("/auth/passkeys/login/verify", async (request, reply) => {
    if (!checkRateLimit(`passkey-login:${request.ip}`, 30, 15 * 60 * 1000).allowed) return reply.code(429).send({ error: "too_many_requests" });
    const body = z.object({ flowId: z.string().min(10).max(64), response: z.record(z.string(), z.unknown()) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_input" });

    const expectedChallenge = takeChallenge(`auth:${body.data.flowId}`);
    if (!expectedChallenge) return reply.code(400).send({ error: "challenge_expired" });

    const response = body.data.response as unknown as AuthenticationResponseJSON;
    const passkey = typeof response.id === "string" ? await prisma.passkey.findUnique({ where: { credentialId: response.id }, include: { user: true } }) : null;
    if (!passkey || passkey.user.isSystem) return reply.code(401).send({ error: "unknown_passkey" });
    const user = passkey.user;

    // La clé doit appartenir au compte annoncé par l'appareil.
    const handle = response.response?.userHandle;
    if (handle && Buffer.from(handle, "base64url").toString("utf8") !== user.id) return reply.code(401).send({ error: "unknown_passkey" });

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await logAuthEvent(user.email, "login_locked", "clé d'accès");
      return reply.code(423).send({ error: "account_locked", retryAt: user.lockedUntil });
    }

    const { rpID, origins } = relyingParty(request);
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: origins,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(passkey.publicKey),
          counter: passkey.counter,
          transports: passkey.transports ? JSON.parse(passkey.transports) : undefined,
        },
      });
    } catch {
      await logAuthEvent(user.email, "login_passkey_failed", passkey.name);
      return reply.code(401).send({ error: "invalid_credentials" });
    }
    if (!verification.verified) return reply.code(401).send({ error: "invalid_credentials" });

    if (user.suspendedAt) {
      await logAuthEvent(user.email, "login_suspended", "clé d'accès");
      return reply.code(403).send({ error: "account_suspended" });
    }

    await prisma.passkey.update({
      where: { id: passkey.id },
      data: { counter: verification.authenticationInfo.newCounter, lastUsedAt: new Date(), backedUp: verification.authenticationInfo.credentialBackedUp },
    });
    if (user.failedLoginAttempts > 0) await prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lockedUntil: null } });
    await logAuthEvent(user.email, "login_ok", `clé d'accès : ${passkey.name}`);
    await createSession(user.id, reply, { userAgent: request.headers["user-agent"], ip: request.ip });
    return reply.send({ status: "authenticated" });
  });

  // ---- Gérer ses clés (Mon profil) ----
  app.get("/auth/passkeys", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    const list = await prisma.passkey.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
    return reply.send({ passkeys: list.map(serialize) });
  });

  app.patch("/auth/passkeys/:id", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    const { id } = request.params as { id: string };
    const body = z.object({ name: nameSchema }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_input" });
    const { count } = await prisma.passkey.updateMany({ where: { id, userId: user.id }, data: { name: body.data.name } });
    if (!count) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });

  app.delete("/auth/passkeys/:id", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    const { id } = request.params as { id: string };
    const p = await prisma.passkey.findFirst({ where: { id, userId: user.id } });
    if (!p) return reply.code(404).send({ error: "not_found" });
    await prisma.passkey.delete({ where: { id } });
    await logAuthEvent(user.email, "passkey_removed", p.name);
    return reply.code(204).send();
  });
}
