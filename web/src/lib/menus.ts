// Bibliothèque de repas intégrée : des repères, pas une prescription diététique.
export type DayType = "repos" | "courte" | "longue" | "brevet";
export const DAY_LABEL: Record<DayType, string> = { repos: "Repos", courte: "Sortie courte (< 2 h)", longue: "Sortie longue (2 à 5 h)", brevet: "Brevet (5 h et +)" };

interface Meal {
  text: string;
  buy: string[];
}

const BREAKFAST: Meal[] = [
  { text: "Flocons d'avoine, lait, banane et noix", buy: ["Flocons d'avoine", "Lait", "Bananes", "Noix"] },
  { text: "Pain complet, œufs et un fruit", buy: ["Pain complet", "Œufs", "Fruits de saison"] },
  { text: "Fromage blanc, muesli et fruits", buy: ["Fromage blanc", "Muesli", "Fruits de saison"] },
  { text: "Pain complet, beurre, confiture et yaourt", buy: ["Pain complet", "Beurre", "Confiture", "Yaourts"] },
];
const LUNCH: Meal[] = [
  { text: "Poulet, riz complet et légumes rôtis", buy: ["Poulet", "Riz complet", "Légumes de saison"] },
  { text: "Salade de lentilles, œufs et crudités", buy: ["Lentilles", "Œufs", "Crudités"] },
  { text: "Saumon, pommes de terre et haricots verts", buy: ["Saumon", "Pommes de terre", "Haricots verts"] },
  { text: "Pâtes complètes, thon, tomate et salade", buy: ["Pâtes complètes", "Thon", "Sauce tomate", "Salade verte"] },
  { text: "Bœuf maigre, semoule et ratatouille", buy: ["Bœuf maigre", "Semoule", "Légumes de saison"] },
];
const DINNER: Meal[] = [
  { text: "Soupe de légumes, omelette et pain", buy: ["Légumes de saison", "Œufs", "Pain complet"] },
  { text: "Poisson blanc, quinoa et courgettes", buy: ["Poisson blanc", "Quinoa", "Courgettes"] },
  { text: "Pois chiches au curry et riz", buy: ["Pois chiches", "Lait de coco", "Riz complet"] },
  { text: "Dinde, patate douce et brocoli", buy: ["Dinde", "Patates douces", "Brocoli"] },
  { text: "Gratin de légumes, jambon et salade", buy: ["Légumes de saison", "Jambon", "Fromage râpé", "Salade verte"] },
  { text: "Tofu sauté, nouilles et légumes", buy: ["Tofu", "Nouilles", "Légumes de saison"] },
];
const SNACK: Meal[] = [
  { text: "Yaourt ou fromage blanc et un fruit", buy: ["Yaourts", "Fruits de saison"] },
  { text: "Poignée d'amandes et compote", buy: ["Amandes", "Compotes"] },
  { text: "Pain et fromage", buy: ["Pain complet", "Fromage"] },
];

const RIDE: Record<DayType, string | null> = {
  repos: null,
  courte: "De l'eau, et une banane si la sortie est intense.",
  longue: "Environ 500 ml d'eau par heure ; à partir de la 2e heure, 30 à 60 g de glucides par heure (barres, pâtes de fruits, bananes).",
  brevet: "Mange dès la première heure et sans attendre la faim : 40 à 60 g de glucides par heure, du salé aux contrôles, environ 500 ml d'eau par heure.",
};

export function dayPlan(type: DayType, index: number, lighten: boolean) {
  const big = type === "longue" || type === "brevet";
  const pick = (l: Meal[], shift: number) => l[(index + shift) % l.length];
  const meals = [
    { name: "Petit-déjeuner", ...pick(BREAKFAST, 0) },
    { name: "Déjeuner", ...pick(LUNCH, 0) },
    { name: "Collation", ...pick(SNACK, 0) },
    { name: "Dîner", ...pick(DINNER, 0) },
  ];
  const tip = big
    ? "Féculents à volonté selon ta faim : aucune restriction ce jour-là. Des protéines dans les 2 h après l'arrivée."
    : lighten
      ? "Pour ton objectif : des protéines à chaque repas, la moitié de l'assiette en légumes, une part de féculents un peu plus petite au dîner."
      : "Des protéines à chaque repas et des féculents selon ta faim.";
  return { meals, ride: RIDE[type], tip };
}

export function shoppingList(types: DayType[]): [string, number][] {
  const count = new Map<string, number>();
  types.forEach((t, i) => dayPlan(t, i, false).meals.forEach((m) => m.buy.forEach((b) => count.set(b, (count.get(b) ?? 0) + 1))));
  return [...count].sort((a, b) => a[0].localeCompare(b[0], "fr"));
}
