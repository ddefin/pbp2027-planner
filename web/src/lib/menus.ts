// Bibliothèque de repas intégrée : des repères, pas une prescription diététique.
export type DayType = "repos" | "recup" | "courte" | "longue" | "brevet";
export const DAY_LABEL: Record<DayType, string> = { repos: "Repos", recup: "Récupération", courte: "Sortie courte", longue: "Sortie longue", brevet: "Brevet" };
export const DAY_ICON: Record<DayType, string> = { repos: "🛋️", recup: "🧘", courte: "🚴", longue: "⛰️", brevet: "🏁" };

export const AISLES = ["Fruits et légumes (frais ou surgelés)", "Viande, poisson, œufs", "Crémerie", "Épicerie"] as const;
type Aisle = 0 | 1 | 2 | 3;
interface Meal {
  text: string;
  buy: [string, Aisle][];
}

const BREAKFAST: Meal[] = [
  { text: "Porridge : flocons d'avoine, lait, banane, noix", buy: [["Flocons d'avoine", 3], ["Lait", 2], ["Bananes", 0], ["Noix", 3]] },
  { text: "Pain complet, 2 œufs, un kiwi", buy: [["Pain complet", 3], ["Œufs", 1], ["Kiwis", 0]] },
  { text: "Fromage blanc, muesli, pomme râpée", buy: [["Fromage blanc", 2], ["Muesli", 3], ["Pommes", 0]] },
  { text: "Pan con tomate, jambon cru, une orange", buy: [["Pain complet", 3], ["Tomates", 0], ["Jambon cru", 1], ["Oranges", 0]] },
];
const BREAKFAST_BIG: Meal[] = [
  { text: "Grand porridge au lait, banane, miel, et une tartine", buy: [["Flocons d'avoine", 3], ["Lait", 2], ["Bananes", 0], ["Miel", 3], ["Pain complet", 3]] },
  { text: "Riz au lait, compote, pain et confiture", buy: [["Riz rond", 3], ["Lait", 2], ["Compotes", 3], ["Pain complet", 3], ["Confiture", 3]] },
  { text: "Pain, beurre, miel, yaourt et banane", buy: [["Pain complet", 3], ["Beurre", 2], ["Miel", 3], ["Yaourts", 2], ["Bananes", 0]] },
];
const LUNCH: Meal[] = [
  { text: "Poulet rôti, riz complet, carottes et poireaux", buy: [["Poulet", 1], ["Riz complet", 3], ["Carottes", 0], ["Poireaux", 0]] },
  { text: "Salade de lentilles, œufs durs, betterave", buy: [["Lentilles", 3], ["Œufs", 1], ["Betteraves", 0]] },
  { text: "Saumon, pommes de terre vapeur, haricots verts", buy: [["Saumon", 1], ["Pommes de terre", 0], ["Haricots verts", 0]] },
  { text: "Pâtes complètes, thon, sauce tomate, salade", buy: [["Pâtes complètes", 3], ["Thon", 3], ["Sauce tomate", 3], ["Salade verte", 0]] },
  { text: "Bœuf maigre, semoule, légumes du couscous", buy: [["Bœuf maigre", 1], ["Semoule", 3], ["Carottes", 0], ["Courgettes", 0]] },
  { text: "Pois chiches, épinards et œuf à l'espagnole", buy: [["Pois chiches", 3], ["Épinards", 0], ["Œufs", 1]] },
];
const DINNER: Meal[] = [
  { text: "Soupe de légumes, omelette, pain", buy: [["Poireaux", 0], ["Carottes", 0], ["Œufs", 1], ["Pain complet", 3]] },
  { text: "Cabillaud, quinoa, courgettes", buy: [["Cabillaud", 1], ["Quinoa", 3], ["Courgettes", 0]] },
  { text: "Escalope de dinde, patate douce, brocoli", buy: [["Dinde", 1], ["Patates douces", 0], ["Brocoli", 0]] },
  { text: "Curry de pois chiches, riz, épinards", buy: [["Pois chiches", 3], ["Riz complet", 3], ["Épinards", 0]] },
  { text: "Gratin de chou-fleur au jambon, salade", buy: [["Chou-fleur", 0], ["Jambon", 1], ["Fromage râpé", 2], ["Salade verte", 0]] },
  { text: "Tofu sauté, nouilles, poivrons", buy: [["Tofu", 3], ["Nouilles", 3], ["Poivrons", 0]] },
];
const DINNER_BIG: Meal[] = [
  { text: "Pâtes à la bolognaise, parmesan, compote", buy: [["Pâtes", 3], ["Bœuf maigre", 1], ["Sauce tomate", 3], ["Parmesan", 2], ["Compotes", 3]] },
  { text: "Risotto au poulet et champignons, fruit", buy: [["Riz rond", 3], ["Poulet", 1], ["Champignons", 0], ["Pommes", 0]] },
  { text: "Tortilla de pommes de terre, pain, yaourt au miel", buy: [["Pommes de terre", 0], ["Œufs", 1], ["Pain complet", 3], ["Yaourts", 2], ["Miel", 3]] },
];
const SNACK: Meal[] = [
  { text: "Yaourt et une pomme", buy: [["Yaourts", 2], ["Pommes", 0]] },
  { text: "Une poignée d'amandes et une compote", buy: [["Amandes", 3], ["Compotes", 3]] },
  { text: "Pain et fromage", buy: [["Pain complet", 3], ["Fromage", 2]] },
  { text: "Fromage blanc et kiwi", buy: [["Fromage blanc", 2], ["Kiwis", 0]] },
];

const RIDE: Partial<Record<DayType, string>> = {
  courte: "De l'eau suffit. Une banane si la sortie est intense.",
  longue: "Environ 500 ml d'eau par heure, davantage s'il fait chaud. Dès la 2e heure, 30 à 60 g de glucides par heure (une banane ou une barre ≈ 25 g).",
  brevet: "40 à 60 g de glucides par heure dès la première heure, sans attendre la faim. Du salé et un vrai repas aux contrôles. Environ 500 ml d'eau par heure.",
};

// Repères courants en sports d'endurance, en grammes par kilo et par jour.
const CARBS: Record<DayType, [number, number]> = { repos: [3, 4], recup: [5, 6], courte: [4, 5], longue: [6, 8], brevet: [8, 10] };

export const MEALS = ["Petit-déjeuner", "Déjeuner", "Collation", "Dîner"] as const;

export interface DayInput {
  date: string;
  type: DayType;
  eve: boolean; // veille de sortie longue ou de brevet
  swaps: number[]; // décalages « autre idée », un par repas
}

export function dayPlan({ date, type, eve, swaps }: DayInput, lighten: boolean, weightKg: number | null) {
  const big = type === "longue" || type === "brevet";
  const seed = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
  // Peu de recettes par semaine (2 ou 3 par repas) : des courses courtes, et des restes utiles.
  const block = Math.floor(seed / 14); // on change de recettes toutes les 2 semaines
  const variety = [big ? 1 : 2, 3, 2, 2];
  const lists = [big ? BREAKFAST_BIG : BREAKFAST, LUNCH, SNACK, big || eve || type === "recup" ? DINNER_BIG : DINNER];
  const meals = lists.map((l, i) => ({ name: MEALS[i], ...l[(block * variety[i] + (seed % variety[i]) + (swaps[i] ?? 0)) % l.length] }));
  const g = (perKg: number) => Math.round((perKg * (weightKg ?? 0)) / 10) * 10;
  // Veille de grosse sortie : au moins l'apport d'une sortie longue.
  const carbs = eve && !big ? CARBS.longue : CARBS[type];
  const cut = lighten && !big && !eve && type !== "recup";
  return {
    meals,
    ride: RIDE[type] ?? null,
    grams: weightKg ? { protein: [g(1.4), g(1.8)] as const, carbs: [g(carbs[0]), g(carbs[1])] as const } : null,
    tip: big
      ? "Aucune restriction aujourd'hui. Des protéines et des féculents dans les 2 heures après l'arrivée."
      : eve
        ? "Grosse sortie demain : une bonne part de féculents ce soir, et pas de restriction."
        : type === "recup"
          ? "On recharge : mange à ta faim, sans restriction."
          : cut
            ? "Pour ton objectif : la moitié de l'assiette en légumes, des protéines à chaque repas et une part de féculents un peu plus petite au dîner."
            : "Des protéines à chaque repas, des légumes, et des féculents selon ta faim.",
  };
}

export function shoppingList(days: DayInput[]): { aisle: string; items: [string, number][] }[] {
  const counts = AISLES.map(() => new Map<string, number>());
  for (const d of days) for (const m of dayPlan(d, false, null).meals) for (const [item, aisle] of m.buy) counts[aisle].set(item, (counts[aisle].get(item) ?? 0) + 1);
  return AISLES.map((aisle, i) => ({ aisle, items: [...counts[i]].sort((a, b) => a[0].localeCompare(b[0], "fr")) }));
}
