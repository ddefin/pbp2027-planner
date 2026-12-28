import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma, retryWhenBusy } from "../db.js";
import { sameOrigin } from "../lib/adminGuard.js";
import { bodyReport } from "../lib/bodyMetrics.js";
import { MAX_WEEKLY_KG, goalProblem, goalStatus, parseSleep, sleepReport } from "../lib/healthPlan.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { getSessionUser } from "../lib/session.js";
import { measures } from "../lib/withings.js";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const goalBody = z.object({ targetKg: z.number().min(40).max(200), heightCm: z.number().int().min(130).max(220), weeklyKg: z.number().min(0.1).max(MAX_WEEKLY_KG) });
const sleepBody = z.object({ samples: z.string().max(100_000) });

// Objectif et sommeil : chaque membre ne lit et n'écrit que SES données.
export async function healthRoutes(app: FastifyInstance) {
  async function member(request: Parameters<typeof getSessionUser>[0], reply: import("fastify").FastifyReply) {
    const user = await getSessionUser(request);
    if (!user) return void reply.code(401).send({ error: "unauthenticated" });
    if (request.method !== "GET" && !sameOrigin(request)) return void reply.code(403).send({ error: "bad_origin" });
    return user;
  }

  app.get("/health-plan", async (request, reply) => {
    const user = await member(request, reply);
    if (!user) return reply;
    reply.header("Cache-Control", "no-store");
    const [goal, key, nights] = await Promise.all([
      prisma.healthGoal.findUnique({ where: { userId: user.id } }),
      prisma.sleepKey.findUnique({ where: { userId: user.id } }),
      prisma.sleepNight.findMany({ where: { userId: user.id }, orderBy: { date: "desc" }, take: 14 }),
    ]);
    return {
      goal: goal && { targetKg: goal.targetKg, startKg: goal.startKg, weeklyKg: goal.weeklyKg, heightCm: goal.heightCm },
      hasKey: Boolean(key),
      nights: nights.map((n) => ({ date: n.date, asleep: n.asleep })),
      sleep: sleepReport(nights),
    };
  });

  // Position par rapport à la courbe : à partir de la moyenne 7 jours calculée pour /withings.
  app.get("/health-plan/status", async (request, reply) => {
    const user = await member(request, reply);
    if (!user) return reply;
    reply.header("Cache-Control", "no-store");
    const goal = await prisma.healthGoal.findUnique({ where: { userId: user.id } });
    if (!goal) return { status: null };
    const q = z.object({ weekKg: z.coerce.number().positive().optional() }).safeParse(request.query);
    return { status: goalStatus(goal, q.success ? (q.data.weekKg ?? null) : null) };
  });

  app.put("/health-plan/goal", async (request, reply) => {
    const user = await member(request, reply);
    if (!user) return reply;
    const body = goalBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid" });
    if (!checkRateLimit(`health-goal:${user.id}`, 10, 10 * 60_000).allowed) return reply.code(429).send({ error: "rate_limited" });
    const list = await measures(user.id).catch(() => null);
    const report = list ? bodyReport(list, null, null) : null;
    const current = report?.weekKg ?? report?.latestKg ?? null;
    if (current === null) return reply.code(409).send({ error: "no_weighing" });
    const problem = goalProblem(body.data.targetKg, current, body.data.heightCm);
    if (problem) return reply.code(422).send({ error: problem });
    const data = { ...body.data, startKg: current, startAt: new Date() };
    await retryWhenBusy(() => prisma.healthGoal.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data }));
    return { ok: true };
  });

  app.delete("/health-plan/goal", async (request, reply) => {
    const user = await member(request, reply);
    if (!user) return reply;
    await prisma.healthGoal.deleteMany({ where: { userId: user.id } });
    return { ok: true };
  });

  app.post("/health-plan/sleep-key", async (request, reply) => {
    const user = await member(request, reply);
    if (!user) return reply;
    const token = randomBytes(24).toString("base64url");
    await retryWhenBusy(() => prisma.sleepKey.upsert({ where: { userId: user.id }, create: { userId: user.id, tokenHash: hash(token) }, update: { tokenHash: hash(token), createdAt: new Date() } }));
    return { token }; // affichée une seule fois
  });

  // Coupe le raccourci et efface les nuits.
  app.delete("/health-plan/sleep", async (request, reply) => {
    const user = await member(request, reply);
    if (!user) return reply;
    await prisma.sleepKey.deleteMany({ where: { userId: user.id } });
    await prisma.sleepNight.deleteMany({ where: { userId: user.id } });
    return { ok: true };
  });

  // Appelée par le raccourci iPhone : pas de cookie, clé personnelle en en-tête.
  app.post("/health-plan/sleep", async (request, reply) => {
    if (!checkRateLimit(`sleep:${request.ip}`, 30, 10 * 60_000).allowed) return reply.code(429).send({ error: "rate_limited" });
    const token = /^Bearer\s+(\S+)$/.exec(request.headers.authorization ?? "")?.[1];
    const key = token ? await prisma.sleepKey.findUnique({ where: { tokenHash: hash(token) }, include: { user: true } }) : null;
    if (!key) return reply.code(401).send({ error: "bad_key" });
    const body = sleepBody.safeParse(request.body);
    const night = body.success ? parseSleep(body.data.samples) : null;
    if (!night) return reply.code(400).send({ error: "no_sleep" });
    const where = { userId_date: { userId: key.userId, date: night.date } };
    await retryWhenBusy(() => prisma.sleepNight.upsert({ where, create: { userId: key.userId, ...night }, update: { asleep: night.asleep } }));
    return night;
  });
}
