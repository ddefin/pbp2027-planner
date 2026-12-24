// Audit d'accessibilité (axe-core, WCAG 2.2 AA) des pages principales, à lancer contre un
// serveur LOCAL de test. Outils installés à la demande, hors des dépendances du projet
// (ils alourdiraient l'image Docker) :
//   npm install --no-save playwright axe-core && npx playwright install chromium
//   BASE=http://localhost:3001 EMAIL=… PASSWORD=… node scripts/a11y-audit.mjs
// Pages avec données : variables affichées par scripts/a11y-seed.ts (SHARE, ROADBOOK, BRM, CATALOG, ADMIN, USER_ID).
//
// Code de sortie 1 s'il reste une violation « serious » ou « critical ».
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const BASE = process.env.BASE ?? "http://localhost:3001";
if (!/localhost|127\.0\.0\.1/.test(BASE)) {
  console.error("Ce script est fait pour un serveur local de test.");
  process.exit(2);
}
const anon = ["/login", "/inscription", "/mot-de-passe-oublie", "/reinitialiser-mot-de-passe?token=test", ...(process.env.SHARE ? [`/r/${process.env.SHARE}`] : [])];
const rb = process.env.ROADBOOK;
const member = ["/", "/calendrier", "/parcours-pbp", "/roadbooks", ...(rb ? [`/roadbooks/${rb}`, `/roadbooks/${rb}#partage`] : []), "/carte-groupe", "/actualites", "/messagerie", "/profil", "/profil#strava", "/page-inconnue"];
if (process.env.BRM) member.push(`/brm/${process.env.BRM}/parcours`, `/brm/${process.env.BRM}/dossier`);
if (process.env.CATALOG) member.push(`/brm/${process.env.CATALOG}/dossier`);
if (process.env.ADMIN) member.push("/webhooks", "/admin", "/admin/utilisateurs", `/admin/utilisateurs/${process.env.USER_ID}`, "/admin/contenus", "/admin/journaux", "/admin/journaux?onglet=comptes", "/admin/annonces", "/admin/parametres");

const browser = await chromium.launch();
let serious = 0;
for (const [who, list] of [["anonyme", anon], ["membre", member]]) {
  if (who === "membre" && !process.env.EMAIL) continue;
  for (const [viewport, colorScheme] of [[{ width: 390, height: 844 }, "light"], [{ width: 1280, height: 900 }, "light"], [{ width: 1280, height: 900 }, "dark"]]) {
    const ctx = await browser.newContext({ viewport, colorScheme, serviceWorkers: "block" });
    const page = await ctx.newPage();
    if (who === "membre") {
      await page.goto(`${BASE}/login`);
      await page.locator("input").first().fill(process.env.EMAIL);
      await page.locator("input[type=password]").first().fill(process.env.PASSWORD ?? "");
      await page.locator("button[type=submit]").first().click();
      await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
    }
    for (const path of list) {
      await page.goto(BASE + path);
      await page.waitForTimeout(1500);
      for (const h of await page.locator('.disc-head[aria-expanded="false"], .dz-lodging-toggle[aria-expanded="false"], main button[aria-expanded="false"]:not([aria-haspopup])').all()) await h.click({ timeout: 800 }).catch(() => {});
      await page.evaluate(() => scrollTo(0, 0)); // sinon la barre du haut recouvre un bouton
      await page.addScriptTag({ content: AXE });
      const violations = await page.evaluate(async () => {
        // @ts-expect-error axe injecté dans la page
        const r = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
        // Repères de carte : leur place et leur taille sont imposées par la géographie (exception
        // « essentiel » du critère 2.5.8) ; la même information est dans les tableaux.
        for (const v of r.violations) if (v.id === "target-size") v.nodes = v.nodes.filter((n) => !document.querySelector(n.target[0])?.closest(".leaflet-marker-pane"));
        return r.violations.filter((v) => v.nodes.length).map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, first: v.nodes.slice(0, 3).map((n) => `${n.target.join(" ")} [${(n.any[0] ?? n.all[0] ?? n.none[0])?.message ?? ""}]`).join(" ; ") }));
      });
      const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      serious += bad.length;
      console.log(`${bad.length ? "✗" : "✓"} ${who} ${viewport.width}px ${colorScheme} ${path}${violations.length ? " — " + violations.map((v) => `${v.id} (${v.impact}, ${v.n}) ${v.first ?? ""}`).join(" | ") : ""}`);
    }
    // Clavier : dans chaque groupe d'onglets, la flèche droite doit changer d'onglet.
    if (who === "membre" && viewport.width > 1000 && colorScheme === "light") {
      for (const path of list) {
        await page.goto(BASE + path);
        await page.waitForTimeout(900);
        for (const tl of await page.locator('[role="tablist"]:visible').all()) {
          const name = await tl.getAttribute("aria-label");
          if ((await tl.locator('[role="tab"]').count()) < 2) continue;
          await tl.locator('[role="tab"][aria-selected="true"]').focus();
          const before = await page.evaluate(() => document.activeElement?.textContent);
          await page.keyboard.press("ArrowRight");
          await page.waitForTimeout(200);
          const ok = await page.evaluate((b) => document.activeElement?.getAttribute("role") === "tab" && document.activeElement.textContent !== b && document.activeElement.getAttribute("aria-selected") === "true", before);
          if (!ok) serious++;
          console.log(`${ok ? "✓" : "✗"} clavier ${path} onglets « ${name} »`);
        }
        // Débordement horizontal à 320 px (équivaut à un zoom de 400 %).
        await page.setViewportSize({ width: 320, height: 800 });
        await page.waitForTimeout(250);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (over > 2) serious++;
        console.log(`${over > 2 ? "✗" : "✓"} zoom 400 % ${path}${over > 2 ? ` déborde de ${over}px` : ""}`);
        await page.setViewportSize(viewport);
      }
    }
    await ctx.close();
  }
}
await browser.close();
process.exit(serious ? 1 : 0);
