import type { KeyboardEvent } from "react";

// Clavier d'un groupe d'onglets (role="tablist") : ← → passent d'un onglet à l'autre,
// Début / Fin vont au premier / dernier. À poser sur le conteneur ; chaque onglet reçoit
// tabIndex={tabStop(actif)} pour que la touche Tab n'entre que sur l'onglet actif.
export function tabListKeys(e: KeyboardEvent<HTMLElement>) {
  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])'));
  const i = tabs.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  const n = tabs.length;
  const next = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  tabs[next].click();
  tabs[next].focus();
}

export const tabStop = (selected: boolean) => (selected ? 0 : -1);
