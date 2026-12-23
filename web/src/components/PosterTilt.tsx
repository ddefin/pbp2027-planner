import { useEffect, useRef, type ReactNode } from "react";

// Effet 3D discret : l'affiche s'incline vers la souris (ou selon l'inclinaison du téléphone
// sur Android), avec un reflet qui glisse et une ombre qui se déplace en sens inverse.
// Désactivé si « réduire les animations » est demandé. Aucun calcul hors d'une image d'animation.
const MAX_DEG = 9;

export function PosterTilt({ area, children }: { area: React.RefObject<HTMLElement>; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    const zone = area.current;
    if (!el || !zone) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let frame = 0;
    let target = { x: 0, y: 0, on: 0 };
    const apply = () => {
      frame = 0;
      el.style.setProperty("--ry", `${(target.x * MAX_DEG).toFixed(2)}deg`);
      el.style.setProperty("--rx", `${(-target.y * MAX_DEG).toFixed(2)}deg`);
      el.style.setProperty("--gx", `${(50 + target.x * 50).toFixed(1)}%`);
      el.style.setProperty("--gy", `${(50 + target.y * 50).toFixed(1)}%`);
      el.style.setProperty("--glare", String(target.on));
      el.style.setProperty("--sx", `${(-target.x * 18).toFixed(1)}px`);
      el.style.setProperty("--sy", `${(24 - target.y * 14).toFixed(1)}px`);
    };
    const schedule = (x: number, y: number, on: number) => {
      target = { x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)), on };
      if (!frame) frame = requestAnimationFrame(apply);
    };

    // Souris : position par rapport au centre de l'affiche, sur tout le panneau.
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const r = el.getBoundingClientRect();
      schedule((e.clientX - (r.left + r.width / 2)) / (r.width / 1.4), (e.clientY - (r.top + r.height / 2)) / (r.height / 1.4), 1);
    };
    const onLeave = () => schedule(0, 0, 0);
    zone.addEventListener("pointermove", onMove);
    zone.addEventListener("pointerleave", onLeave);

    // Téléphone (Android) : inclinaison de l'appareil. iOS exige une autorisation : on s'abstient.
    const needsPermission = typeof (DeviceOrientationEvent as unknown as { requestPermission?: unknown }).requestPermission === "function";
    let base: { b: number; g: number } | null = null;
    const onTilt = (e: DeviceOrientationEvent) => {
      if (e.beta == null || e.gamma == null) return;
      base ??= { b: e.beta, g: e.gamma }; // position de départ = « à plat »
      schedule((e.gamma - base.g) / 25, (e.beta - base.b) / 25, 0.6);
    };
    const touchOnly = window.matchMedia("(hover: none)").matches;
    if (touchOnly && !needsPermission && "DeviceOrientationEvent" in window) window.addEventListener("deviceorientation", onTilt);

    return () => {
      zone.removeEventListener("pointermove", onMove);
      zone.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("deviceorientation", onTilt);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [area]);

  return (
    <div className="poster-tilt" ref={ref}>
      {children}
      <span className="poster-glare" aria-hidden="true" />
    </div>
  );
}
