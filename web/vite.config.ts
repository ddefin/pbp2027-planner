import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { compression } from "vite-plugin-compression2";

// Polices visibles dès le premier affichage : demandées avec la page, sans attendre le
// JavaScript et la feuille de style. Le texte ne « saute » plus à leur arrivée.
const FIRST_FONTS = /^assets\/(source-sans-3-latin-(400|700)|oswald-latin-700|jetbrains-mono-latin-500)-normal-[\w-]+\.woff2$/;
function preloadFonts(): Plugin {
  return {
    name: "preload-fonts",
    transformIndexHtml: {
      order: "post",
      handler: (_html, ctx) =>
        Object.keys(ctx.bundle ?? {})
          .filter((f) => FIRST_FONTS.test(f))
          .map((f) => ({ tag: "link", attrs: { rel: "preload", as: "font", type: "font/woff2", crossorigin: "", href: `/${f}` }, injectTo: "head" as const })),
    },
  };
}

// En dev, le front (5173) et l'API (3001) sont deux origines distinctes :
// le proxy évite le CORS et garde les requêtes same-origin pour le cookie de session.
// Toutes les routes backend sont sous /api (voir src/server.ts) pour ne jamais entrer
// en collision avec une route côté client (ex. /messagerie existe des deux côtés).
// En prod, même logique via le reverse proxy (voir web/README.md).
export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        // Lots stables d'une version à l'autre (gardés en cache par le navigateur) :
        // React + routeur d'un côté, la carte Leaflet de l'autre.
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//.test(id)) return "vendor";
          if (/node_modules\/leaflet\//.test(id)) return "leaflet";
          return undefined;
        },
      },
    },
  },
  plugins: [
    react(),
    preloadFonts(),
    // Versions .br et .gz prêtes à servir (voir preCompressed dans src/server.ts) : le
    // NAS ne compresse pas les fichiers à chaque requête.
    compression({ algorithms: ["brotliCompress", "gzip"], threshold: 1024, exclude: [/\.(png|woff2|br|gz)$/] }),
    VitePWA({
      registerType: "autoUpdate",
      // Enregistré à la main dans main.tsx (registerSW) plutôt que par le script
      // auto-injecté par défaut — évite un double enregistrement du service worker.
      injectRegister: false,
      // L'app a besoin du réseau pour l'essentiel (connexion, messagerie temps réel,
      // météo) — l'objectif ici n'est pas un vrai mode déconnecté, juste que la carte
      // et le profil d'élévation d'un BRM déjà consultés restent utilisables avec un
      // réseau mobile capricieux en plein brevet, sans réinstaller l'app.
      workbox: {
        // INDISPENSABLE avec injectRegister:false : le plugin n'active ces deux options
        // tout seul que s'il injecte lui-même l'enregistrement. Sans elles, la nouvelle
        // version restait « en attente » tant qu'un onglet (ou l'appli installée) restait
        // ouvert : après un déploiement on gardait l'ancien site, même en rechargeant.
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ["**/*.{js,css,html,png,svg,ico,woff2}"],
        // Pas de téléchargement d'avance pour les gros lots rarement utiles (aperçu PDF,
        // console d'administration) : ils ralentissaient la première visite. Ils restent
        // chargés normalement quand on ouvre ces écrans.
        globIgnores: ["**/PdfPreview-*", "**/pdf.worker*", "**/AdminApp-*", "**/adminSchemas-*"],
        // Par défaut, le service worker traite toute navigation (y compris une
        // <iframe src="...">, qui EST une navigation pour le navigateur, pas une
        // simple requête fetch) comme une route de l'app React et la renvoie vers
        // index.html — adapté pour "/profil" ou "/calendrier", pas pour l'aperçu
        // PDF de la licence (page Profil), qui se retrouvait silencieusement
        // remplacé par la page d'accueil de l'app. Exclut tout /api/* de ce
        // mécanisme : ces routes ne rendent jamais du HTML de toute façon.
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // Fonds de carte CyclOSM/Esri/OpenTopoMap (voir TrackMap.tsx) : une fois
            // une zone affichée, ses tuiles restent utilisables hors-ligne.
            urlPattern: /^https:\/\/.*(tile-cyclosm\.openstreetmap\.fr|arcgisonline\.com|tile\.opentopomap\.org|data\.geopf\.fr)\/.*/,
            handler: "CacheFirst",
            options: {
              cacheName: "map-tiles",
              expiration: { maxEntries: 2000, maxAgeSeconds: 30 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Son propre roadbook (tracé, contrôles, allure) : relu hors-ligne si le
            // réseau tombe en plein brevet — le statut avance/retard se calcule ensuite
            // sur le téléphone, sans serveur (web/src/lib/roadbook.ts).
            urlPattern: /\/api\/roadbooks\/[^/]+$/,
            handler: "NetworkFirst",
            options: {
              cacheName: "roadbook-data",
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 20, maxAgeSeconds: 30 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Parcours PBP déjà consulté (tracé, contrôles, météo calculée) : relu
            // hors-ligne en bord de route si le réseau tombe — la carte reste utile
            // sans 4G au milieu de la Bretagne intérieure.
            urlPattern: /\/api\/pbp\/(meta|routes)(\/[^/]+(\/weather)?)?(\?.*)?$/,
            handler: "NetworkFirst",
            options: {
              cacheName: "pbp-route-data",
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 60, maxAgeSeconds: 14 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Tracé/stats d'un BRM déjà consulté : rejoué hors-ligne tel quel, mais une
            // connexion dispo prend toujours le pas (pas de tracé périmé affiché par erreur).
            urlPattern: /\/api\/brm\/catalog\/[^/]+\/(track|track-variants|control-points|meteo)$/,
            handler: "NetworkFirst",
            options: {
              cacheName: "brm-track-data",
              networkTimeoutSeconds: 4,
              expiration: { maxEntries: 100, maxAgeSeconds: 7 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
      manifest: {
        name: "PBP2027 Planner",
        short_name: "PBP2027",
        description: "Organisation collective pour la qualification et le départ du Paris-Brest-Paris 2027.",
        theme_color: "#0f2a4f",
        background_color: "#0f2a4f",
        display: "standalone",
        start_url: "/",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
    }),
  ],
  server: {
    // Autorise le serveur de dev à lire src/shared (calculs du roadbook partagés avec
    // le backend), situé hors du dossier web/.
    fs: { allow: [".."] },
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
