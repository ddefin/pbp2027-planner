import type { FastifyInstance } from "fastify";
import { prisma } from "../db.js";
import { sameOrigin } from "../lib/adminGuard.js";
import { bodyReport } from "../lib/bodyMetrics.js";
import { goalStatus } from "../lib/healthPlan.js";
import { loadActivities } from "../lib/coachReports.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { getSessionUser } from "../lib/session.js";
import { fitness } from "../lib/stravaMetrics.js";
import { WithingsError, authorizeUrl, connect, measures, readState, withingsConfigured, withingsRedirectUri } from "../lib/withings.js";

// Chaque membre relie SA balance et ne voit que ses propres pesées.
export async function withingsRoutes(app: FastifyInstance) {
  app.get("/withings", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    const configured = withingsConfigured() && Boolean(withingsRedirectUri());
    const empty = { configured, connected: false, measures: [], report: null, goal: null, error: null };
    reply.header("Cache-Control", "no-store");
    if (!configured) return empty;
    if (!checkRateLimit(`withings:${user.id}`, 20, 10 * 60_000).allowed) return reply.code(429).send({ error: "rate_limited" });
    try {
      const list = await measures(user.id);
      if (list === null) return empty;
      const strava = await prisma.stravaAccount.findUnique({ where: { userId: user.id } });
      const now = new Date();
      const fit = strava ? fitness(await loadActivities(user.id, now), now) : null;
      const report = bodyReport(list, fit, strava?.ftp ?? null);
      const goal = await prisma.healthGoal.findUnique({ where: { userId: user.id } });
      // 180 jours : de quoi tracer la courbe de l'objectif.
      const since = new Date(now.getTime() - 180 * 86_400_000).toISOString();
      return {
        configured,
        connected: true,
        measures: list.filter((m) => m.at >= since),
        report,
        goal: goal && { targetKg: goal.targetKg, startKg: goal.startKg, startAt: goal.startAt.toISOString(), weeklyKg: goal.weeklyKg, heightCm: goal.heightCm, ...goalStatus(goal, report.weekKg) },
        error: null,
      };
    } catch (err) {
      request.log.error(err, "lecture Withings");
      return { ...empty, connected: true, error: err instanceof WithingsError ? err.message : "Withings est injoignable." };
    }
  });

  app.get("/withings/connect", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    const url = authorizeUrl(user.id);
    if (!url) return reply.code(503).send({ error: "withings_not_configured" });
    return { url };
  });

  app.post("/withings/disconnect", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "unauthenticated" });
    if (!sameOrigin(request)) return reply.code(403).send({ error: "bad_origin" });
    await prisma.withingsAccount.deleteMany({ where: { userId: user.id } });
    return { ok: true };
  });

  // Retour de Withings (public : le cookie de session « strict » n'accompagne pas la
  // navigation). Sans paramètre, répond 200 : Withings vérifie l'URL avec un HEAD.
  app.get("/withings/callback", async (request, reply) => {
    const q = request.query as { code?: string; state?: string; error?: string };
    if (!q.code && !q.state && !q.error) return reply.send({ ok: true });
    const back = (status: string) => reply.redirect(`/profil?withings=${status}#strava`);
    if (q.error) return back("denied");
    const userId = q.state ? readState(q.state) : null;
    if (!userId || !q.code || !withingsConfigured()) return back("invalid");
    try {
      await connect(userId, q.code);
    } catch (err) {
      request.log.error(err, "connexion Withings");
      return back("error");
    }
    return back("ok");
  });
}
