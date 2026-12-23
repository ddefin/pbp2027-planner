// Animation des éléments d'origine de l'affiche (rien n'est ajouté au dessin).
//
// L'affiche a été découpée en calques : `fond.webp` (fond reconstitué) et `calques.webp`
// (cyclistes sans jambes, guirlandes, feux, nuages, soleil…). Tout est exprimé dans le repère
// de l'affiche (600 × 848). Au repos, chaque calque est exactement à sa place d'origine.

export const W = 600;
export const H = 848;

// nom : [x, y, l, h dans l'atlas, x, y dans l'affiche]
const POS = {
  r1: [0, 0, 158, 149, 104, 522],
  r2: [160, 0, 153, 148, 267, 523],
  g2: [0, 151, 168, 106, 420, 185],
  g1: [170, 151, 169, 96, 10, 318],
  fw: [0, 259, 81, 88, 426, 445],
  fb: [83, 259, 87, 85, 461, 399],
  sun: [172, 259, 45, 47, 94, 264],
  sea: [219, 259, 50, 43, 277, 202],
  c1: [271, 259, 52, 17, 59, 198],
  c3: [0, 349, 53, 17, 92, 435],
  c2: [55, 349, 53, 16, 452, 331],
  s1: [110, 349, 41, 9, 67, 571],
  s2: [153, 349, 41, 9, 57, 580],
  s3: [196, 349, 35, 8, 77, 589],
} as const;
type Name = keyof typeof POS;
type P = { x: number; y: number };

const WHITE = "#ffffff";
const NAVY = "#33366a";
const RED = "#d95063";
const BLUE = "#4f98d3";
const TAU = Math.PI * 2;

interface Rider {
  name: "r1" | "r2";
  hip: P;
  crank: P;
  frame: string;
  shorts: string;
  sock: string;
  tubes: number[][];
  chain: number[][];
  wheel: { x: number; y: number; r: number }; // roue arrière, en partie cachée par la jambe
  phase: number;
}
const RIDERS: Rider[] = [
  {
    name: "r1",
    hip: { x: 163, y: 571 },
    crank: { x: 176, y: 637 },
    frame: BLUE,
    shorts: NAVY,
    sock: RED,
    tubes: [[137, 630, 162, 593], [163, 591, 175, 636], [163, 594, 213, 594], [138, 632, 174, 637], [178, 635, 214, 601]],
    chain: [[137, 629, 176, 631], [138, 650, 176, 643]],
    wheel: { x: 136.3, y: 632, r: 25.4 },
    phase: 0,
  },
  {
    name: "r2",
    hip: { x: 329, y: 568 },
    crank: { x: 343, y: 634 },
    frame: RED,
    shorts: WHITE,
    sock: BLUE,
    tubes: [[301, 626, 327, 591], [328, 589, 342, 633], [329, 591, 377, 594], [301, 628, 341, 634], [345, 632, 378, 598]],
    chain: [[302, 626, 343, 628], [305, 646, 343, 640]],
    wheel: { x: 301.6, y: 627.2, r: 24.6 },
    phase: 2.3,
  },
];
const THIGH = 36;
const SHIN = 35;
const PEDAL = 10;

export function createScene(ctx: CanvasRenderingContext2D, fond: CanvasImageSource, calques: CanvasImageSource) {
  const put = (n: Name, dx = 0, dy = 0) => {
    const [sx, sy, w, h, x, y] = POS[n];
    ctx.drawImage(calques, sx, sy, w, h, x + dx, y + dy, w, h);
  };

  // Tissu : le calque est dessiné par fines colonnes, chacune décalée verticalement.
  const wave = (n: Name, dy: (u: number, x: number) => number) => {
    const [sx, sy, w, h, x, y] = POS[n];
    for (let i = 0; i < w; i++) {
      const cw = Math.min(1.35, w - i); // léger recouvrement : aucune couture visible
      ctx.drawImage(calques, sx + i, sy, cw, h, x + i, y + dy(i / w, i), cw, h);
    }
  };

  // Feu : ouverture depuis le centre, tenue, retombée en fondu, court silence.
  const firework = (n: Name, c: P, t: number, period: number) => {
    const k = (t % period) / period;
    let s = 1;
    let a = 1;
    let fall = 0;
    if (k < 0.45) {
      // affiche telle quelle
    } else if (k < 0.68) {
      const q = (k - 0.45) / 0.23;
      a = (1 - q) ** 1.4;
      s = 1 + 0.07 * q;
      fall = 7 * q * q;
    } else if (k < 0.78) return;
    else {
      const q = Math.min(1, (k - 0.78) / 0.17);
      s = 1 - (1 - q) ** 3;
      a = Math.min(1, q * 4);
    }
    ctx.save();
    ctx.globalAlpha = a;
    ctx.translate(c.x, c.y + fall);
    ctx.scale(s, s);
    ctx.translate(-c.x, -c.y);
    put(n);
    ctx.restore();
  };

  const line = (pts: P[], color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  };
  // Membre effilé (largeur a → b).
  const limb = (p: P, q: P, a: number, b: number) => {
    const an = Math.atan2(q.y - p.y, q.x - p.x);
    ctx.beginPath();
    ctx.arc(p.x, p.y, a, an + Math.PI / 2, an - Math.PI / 2);
    ctx.arc(q.x, q.y, b, an - Math.PI / 2, an + Math.PI / 2);
    ctx.closePath();
  };
  const mix = (p: P, q: P, k: number): P => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k });

  const leg = (r: Rider, angle: number) => {
    const pedal = { x: r.crank.x + Math.cos(angle) * PEDAL, y: r.crank.y + Math.sin(angle) * PEDAL };
    // Pointe du pied un peu plus basse en remontant, comme un vrai coup de pédale.
    const tilt = 0.32 - 0.2 * Math.cos(angle);
    const ankle = { x: pedal.x - 9 * Math.cos(tilt) + 3 * Math.sin(tilt), y: pedal.y - 9 * Math.sin(tilt) - 9 };
    const dx = ankle.x - r.hip.x;
    const dy = ankle.y - r.hip.y;
    const d = Math.min(Math.hypot(dx, dy), THIGH + SHIN - 0.5);
    const a = Math.atan2(dy, dx) - Math.acos((THIGH ** 2 + d ** 2 - SHIN ** 2) / (2 * THIGH * d));
    const knee = { x: r.hip.x + Math.cos(a) * THIGH, y: r.hip.y + Math.sin(a) * THIGH };

    line([r.crank, pedal], NAVY, 2.6);
    // Mollet et genou : contour blanc, comme sur l'affiche.
    ctx.strokeStyle = WHITE;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const side = (p: P, q: P, w: number, k: number): P => {
      const an = Math.atan2(q.y - p.y, q.x - p.x) + Math.PI / 2;
      return { x: p.x + Math.cos(an) * w * k, y: p.y + Math.sin(an) * w * k };
    };
    for (const k of [-1, 1]) {
      const p0 = side(mix(r.hip, knee, 0.6), knee, 6.6, k);
      const p1 = side(knee, ankle, k < 0 ? 5.6 : 4.6, k);
      const p2 = side(mix(knee, ankle, 0.8), ankle, 3.6, k);
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(k < 0 ? knee.x + Math.cos(a) * 6 : p1.x, k < 0 ? knee.y + Math.sin(a) * 6 : p1.y, mix(p1, p2, 0.25).x, mix(p1, p2, 0.25).y);
      ctx.lineTo(p2.x, p2.y);
    }
    ctx.stroke();
    // Cuissard.
    ctx.fillStyle = r.shorts;
    limb(r.hip, mix(r.hip, knee, 0.7), 9.8, 5.8);
    ctx.fill();
    // Chaussette.
    ctx.fillStyle = r.sock;
    limb(mix(knee, ankle, 0.74), mix(knee, ankle, 1), 4.4, 4);
    ctx.fill();
    // Chaussure et ses deux points bleus.
    ctx.save();
    ctx.translate(pedal.x, pedal.y);
    ctx.rotate(tilt);
    ctx.fillStyle = WHITE;
    ctx.beginPath();
    ctx.moveTo(-14, -9);
    ctx.quadraticCurveTo(-15.5, 0.5, -11, 0.8);
    ctx.lineTo(7, 0.8);
    ctx.quadraticCurveTo(10.5, 0, 8, -3);
    ctx.quadraticCurveTo(1, -5.5, -4.5, -11);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = BLUE;
    for (const [x, y] of [[-4.5, -7], [-1, -4.6]]) {
      ctx.beginPath();
      ctx.arc(x, y, 1.3, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  };

  const rider = (r: Rider, t: number) => {
    const turn = t * TAU * 0.95 + r.phase; // ~57 tours/minute : cadence de randonneur
    ctx.save();
    // Les deux cyclistes se rapprochent et s'éloignent très légèrement.
    ctx.translate(Math.sin(t * 0.55 + r.phase) * 4, 0);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    leg(r, turn + Math.PI);
    ctx.strokeStyle = WHITE;
    ctx.lineWidth = 4.8;
    ctx.beginPath();
    ctx.arc(r.wheel.x, r.wheel.y, r.wheel.r, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 0.75;
    for (const [a, b, c, d] of r.chain) line([{ x: a, y: b }, { x: c, y: d }], NAVY, 1);
    ctx.globalAlpha = 1;
    for (const [a, b, c, d] of r.tubes) line([{ x: a, y: b }, { x: c, y: d }], r.frame, 4);
    ctx.strokeStyle = NAVY;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(r.crank.x, r.crank.y, 6, 0, TAU);
    ctx.stroke();
    leg(r, turn);
    put(r.name); // maillot et bras par-dessus la cuisse
    ctx.restore();
  };

  return (t: number) => {
    ctx.globalAlpha = 1;
    ctx.drawImage(fond, 0, 0, W, H);

    // Ciel
    put("c1", Math.sin(t * 0.22) * 9);
    put("c2", Math.sin(t * 0.18 + 2) * 9);
    put("c3", Math.sin(t * 0.2 + 4) * 9);
    ctx.save();
    ctx.translate(116.5, 288);
    ctx.rotate(t * 0.12);
    ctx.translate(-116.5, -288);
    put("sun");
    ctx.restore();

    // Les vagues du « E » de BREST ondulent.
    wave("sea", (_u, x) => Math.sin(x * 0.19 - t * 2.2) * 1.3);

    // Guirlandes : attachées aux deux bouts, plus libres au milieu, parcourues par le vent.
    const cloth = (dir: number, ph: number) => (u: number) => {
      const env = Math.sin(Math.PI * u);
      return env * (Math.sin(t * 1.5 + ph) * 2.6 + Math.sin(u * 11 * dir - t * 3.4 + ph) * 1.7 + Math.sin(u * 27 * dir - t * 6.1) * 0.6);
    };
    wave("g1", cloth(1, 0));
    wave("g2", cloth(1, 1.4));

    firework("fb", { x: 505, y: 444 }, t, 5.6);
    firework("fw", { x: 465, y: 486 }, t + 3.1, 5.6);

    // Traits de vitesse : ils filent vers l'arrière puis réapparaissent près de la roue.
    (["s1", "s2", "s3"] as const).forEach((n, i) => {
      const k = (t * 0.85 + i * 0.37) % 1;
      ctx.globalAlpha = Math.min(1, k * 5) * Math.min(1, (1 - k) * 2.2);
      put(n, 16 - 42 * k);
    });
    ctx.globalAlpha = 1;

    for (const r of [...RIDERS].reverse()) rider(r, t);
  };
}
