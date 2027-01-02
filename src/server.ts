import "./lib/httpProxy.js";
import { existsSync } from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import staticFiles from "@fastify/static";
import compress from "@fastify/compress";
import { constants as zlibConstants } from "node:zlib";
import websocket from "@fastify/websocket";
import { enableWal, prisma } from "./db.js";
import { config } from "./config.js";
import { authRoutes } from "./routes/auth.js";
import { passkeyRoutes } from "./routes/passkeys.js";
import { profileRoutes } from "./routes/profile.js";
import { brmRoutes } from "./routes/brm.js";
import { brmDossierRoutes } from "./routes/brmDossier.js";
import { brmEquipeRoutes } from "./routes/brmEquipe.js";
import { brmCatalogRoutes } from "./routes/brmCatalog.js";
import { webhooksRoutes } from "./routes/webhooks.js";
import { parcoursRoutes } from "./routes/parcours.js";
import { meteoRoutes } from "./routes/meteo.js";
import { messagingRoutes } from "./routes/messaging.js";
import { messagingWsRoutes } from "./ws/messaging.js";
import { newsRoutes } from "./routes/news.js";
import { notificationsRoutes } from "./routes/notifications.js";
import { pbpRoutesRoutes } from "./routes/pbpRoutes.js";
import { roadbooksRoutes } from "./routes/roadbooks.js";
import { stravaRoutes } from "./routes/strava.js";
import { withingsRoutes } from "./routes/withings.js";
import { healthRoutes } from "./routes/health.js";
import { agendaRoutes } from "./routes/agenda.js";
import { groupRoutes } from "./routes/group.js";
import { suiviRoutes } from "./routes/suivi.js";
import { adminRoutes } from "./routes/admin/index.js";
import { purgeAuthEvents } from "./lib/authEvents.js";
import { checkWindAlerts } from "./lib/windAlerts.js";
import { scrapeNews } from "./lib/newsScraper.js";
import { checkRoadbookAlerts } from "./lib/roadbookAlerts.js";
import { checkTrackers } from "./lib/trackerCheckins.js";
import { backfillAll, ensureWebhookSubscription, syncAllAccounts } from "./lib/strava.js";
import { sendWeeklyReports } from "./lib/coachReports.js";
import { sendBrmReminders } from "./lib/brmReminders.js";
import { checkBackup, lastBackupAt } from "./lib/backupWatch.js";
import { checkOfficialRoute } from "./lib/pbpRouteWatch.js";
import { startTelegramPolling } from "./lib/telegramBot.js";

const WIND_ALERT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const NEWS_SCRAPE_INTERVAL_MS = config.newsScrapeIntervalHours * 60 * 60 * 1000;

export function buildServer() {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test", trustProxy: true });

  // Réponses texte (JSON de l'API, HTML) compressées : 70 à 80 % de moins sur le réseau.
  // Brotli en qualité 4 : presque aussi compact que le maximum, mais peu coûteux pour le
  // processeur du NAS. Les fichiers déjà compressés (images, PDF) ne sont pas touchés.
  app.register(compress, {
    global: true,
    threshold: 1024,
    encodings: ["br", "gzip"],
    brotliOptions: { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } },
  });
  app.register(cookie);
  app.register(websocket);
  app.register(multipart);

  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    // "same-origin" bloquait aussi le referer vers les tuiles OpenStreetMap
    // (carte Leaflet) — leur politique d'usage des tuiles refuse les requêtes qui
    // n'identifient pas le site appelant. "strict-origin-when-cross-origin" (le
    // défaut des navigateurs modernes) n'envoie que l'origine, pas le chemin, aux
    // sites tiers : reste prudent côté confidentialité tout en débloquant la carte.
    reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
    return payload;
  });

  // Tout sous /api : évite toute collision avec les routes côté client du frontend
  // (ex. /messagerie existe à la fois comme route API — préfixée ici — et comme route
  // React Router : sans préfixe, un rechargement complet sur une URL partagée par les
  // deux serait intercepté par le proxy et renverrait la réponse de l'API au lieu de
  // la page de l'app).
  app.register(
    async (api) => {
      api.register(authRoutes);
      api.register(passkeyRoutes);
      api.register(profileRoutes);
      api.register(brmRoutes);
      api.register(brmDossierRoutes);
      api.register(brmEquipeRoutes);
      api.register(brmCatalogRoutes);
      api.register(webhooksRoutes);
      api.register(parcoursRoutes);
      api.register(meteoRoutes);
      api.register(messagingRoutes);
      api.register(messagingWsRoutes);
      api.register(newsRoutes);
      api.register(notificationsRoutes);
      api.register(pbpRoutesRoutes);
      api.register(roadbooksRoutes);
      api.register(stravaRoutes);
      api.register(withingsRoutes);
      api.register(healthRoutes);
      api.register(agendaRoutes);
      api.register(groupRoutes);
      api.register(suiviRoutes);
      api.register(adminRoutes);
    },
    { prefix: "/api" },
  );

  // Vérifie aussi la DB (pas juste que le process Node répond) : un monitoring externe
  // (Uptime Kuma, etc.) doit détecter une base verrouillée/corrompue, pas seulement un
  // conteneur arrêté.
  app.get("/health", async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch {
      return reply.code(503).send({ status: "degraded", db: "unreachable" });
    }
    return { status: "ok", db: "ok", version: process.env.APP_VERSION ?? "dev", lastBackupAt: (await lastBackupAt())?.toISOString() ?? null };
  });

  // Sert le frontend déjà construit (web/dist) quand il existe, pour le déploiement en
  // un seul conteneur (même origine que l'API, conforme à l'architecture /api voulue).
  // Absent en dev courant (Vite tourne à part) : rien ne se branche, aucun effet de bord.
  const webDistDir = process.env.WEB_DIST_PATH ?? path.resolve(process.cwd(), "web/dist");
  if (existsSync(webDistDir)) {
    // Fichiers construits : versions .br / .gz déjà prêtes (vite-plugin-compression2), servies
    // telles quelles. Les lots d'/assets portent une empreinte dans leur nom : gardés un an
    // par le navigateur. index.html, le service worker et le manifeste sont toujours
    // revalidés, sinon une mise à jour n'arriverait pas.
    app.register(staticFiles, {
      root: webDistDir,
      preCompressed: true,
      cacheControl: false,
      setHeaders: (res, filePath) => {
        const rel = path.relative(webDistDir, filePath).split(path.sep).join("/");
        if (rel.startsWith("assets/") || rel.startsWith("fonts/")) res.header("cache-control", "public, max-age=31536000, immutable");
        else if (/\.(png|svg|ico)(\.(br|gz))?$/.test(rel)) res.header("cache-control", "public, max-age=86400");
        else res.header("cache-control", "no-cache");
      },
    });
    app.setNotFoundHandler((request, reply) => {
      if (request.raw.url?.startsWith("/api") || request.raw.url === "/health") {
        return reply.code(404).send({ error: "not_found" });
      }
      return reply.sendFile("index.html");
    });
  }

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = buildServer();
  await enableWal()
    .then((mode) => mode !== "wal" && app.log.warn(`base de données : mode ${mode} au lieu de wal`))
    .catch((err) => app.log.warn(err, "mode WAL non activé"));
  app
    .listen({ port: config.port, host: "0.0.0.0" })
    .catch((err) => {
      app.log.error(err);
      process.exit(1);
    });

  // Décalé après le démarrage (pas immédiat) pour ne pas ajouter de latence au
  // tout premier health check d'un conteneur qui vient de démarrer ; répété
  // ensuite, pas de sens à vérifier plus souvent que les prévisions ne changent.
  setTimeout(() => {
    checkWindAlerts().catch((err) => app.log.error(err, "checkWindAlerts a échoué"));
    setInterval(() => {
      checkWindAlerts().catch((err) => app.log.error(err, "checkWindAlerts a échoué"));
    }, WIND_ALERT_INTERVAL_MS);
  }, 60_000);

  // Même logique de décalage initial que checkWindAlerts ci-dessus. scrapeNews
  // est un no-op silencieux si les deux sites sources sont injoignables (voir
  // src/lib/newsScraper.ts), jamais bloquant pour le reste du serveur.
  setTimeout(() => {
    scrapeNews().catch((err) => app.log.error(err, "scrapeNews a échoué"));
    setInterval(() => {
      scrapeNews().catch((err) => app.log.error(err, "scrapeNews a échoué"));
    }, NEWS_SCRAPE_INTERVAL_MS);
  }, 60_000);

  // Alertes proactives du canal de suivi (silence, contrôle fermé, météo) toutes les 10 min,
  // et surveillance de la page officielle du parcours toutes les heures.
  setTimeout(() => {
    const alerts = () => checkRoadbookAlerts().catch((err) => app.log.error(err, "checkRoadbookAlerts a échoué"));
    const route = () => checkOfficialRoute().catch((err) => app.log.error(err, "checkOfficialRoute a échoué"));
    const backup = () => checkBackup().catch((err) => app.log.error(err, "checkBackup a échoué"));
    void alerts();
    void route();
    void backup();
    setInterval(backup, 24 * 3_600_000);
    setInterval(() => void purgeAuthEvents().catch(() => undefined), 24 * 3_600_000);
    // Strava : abonnement webhook (une fois), synchro de secours toutes les 6 h (renouvelle
    // aussi les jetons), bilans hebdomadaires du Coach (dimanche soir).
    void ensureWebhookSubscription().then((r) => r === "error" && app.log.warn("abonnement webhook Strava impossible"));
    setInterval(() => void syncAllAccounts().catch((err) => app.log.error(err, "syncAllAccounts a échoué")), 6 * 3_600_000);
    // Rattrapage de tout l'historique Strava (records, KOM, Top 10), à petit débit.
    setInterval(() => void backfillAll().catch((err) => app.log.error(err, "backfillAll a échoué")), 3_600_000);
    // Rappels J-7 et J-1 des BRM choisis sur le calendrier.
    void sendBrmReminders().catch((err) => app.log.error(err, "sendBrmReminders a échoué"));
    setInterval(() => void sendBrmReminders().catch((err) => app.log.error(err, "sendBrmReminders a échoué")), 3_600_000);
    setInterval(() => void sendWeeklyReports().catch((err) => app.log.error(err, "sendWeeklyReports a échoué")), 30 * 60_000);
    setInterval(alerts, 10 * 60_000);
    // Pointage automatique des roadbooks reliés à un tracker GPS.
    setInterval(() => void checkTrackers().catch((err) => app.log.error(err, "checkTrackers a échoué")), 2 * 60_000);
    setInterval(route, 60 * 60_000);
  }, 90_000);

  // Pas de délai ici (contrairement aux deux ci-dessus) : c'est une boucle de
  // long-polling, pas un appel ponctuel — no-op immédiat si TELEGRAM_BOT_TOKEN
  // n'est pas configuré (voir src/lib/telegramBot.ts).
  startTelegramPolling();
}
