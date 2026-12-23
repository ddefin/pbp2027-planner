import { useEffect, useRef, useState } from "react";
import { H, W, createScene } from "./PosterScene";
import fondUrl from "../assets/affiche/fond.webp";
import calquesUrl from "../assets/affiche/calques.webp";

const load = (src: string) =>
  new Promise<HTMLImageElement>((ok, ko) => {
    const im = new Image();
    im.onload = () => ok(im);
    im.onerror = ko;
    im.src = src;
  });

// Toile posée exactement sur l'affiche fixe. Tant que les calques ne sont pas chargés, en cas
// d'échec, ou si « réduire les animations » est demandé, l'affiche d'origine reste visible.
export function PosterAnimation() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    let stopped = false;
    let visible = true;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(canvas.offsetWidth * dpr));
      canvas.height = Math.max(1, Math.round(canvas.offsetHeight * dpr));
    };
    const ro = new ResizeObserver(resize);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
    });

    Promise.all([load(fondUrl), load(calquesUrl)])
      .then(([fond, calques]) => {
        if (stopped) return;
        const draw = createScene(ctx, fond, calques);
        resize();
        ro.observe(canvas);
        io.observe(canvas);
        let t = 0;
        let last = performance.now();
        const tick = (now: number) => {
          frame = requestAnimationFrame(tick);
          const dt = Math.min(0.05, (now - last) / 1000);
          last = now;
          if (!visible) return;
          t += dt;
          ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
          ctx.imageSmoothingQuality = "high";
          draw(t);
        };
        frame = requestAnimationFrame(tick);
        setReady(true);
      })
      .catch(() => undefined);

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      ro.disconnect();
      io.disconnect();
    };
  }, []);

  return <canvas ref={ref} className={`poster-anim${ready ? " is-ready" : ""}`} aria-hidden="true" />;
}
