import { useRef, type ReactNode } from "react";
import { PosterTilt } from "./PosterTilt";
import { PosterAnimation } from "./PosterAnimation";
import afficheJpg from "../assets/affiche-pbp2027.jpg";
import afficheFlou from "../assets/affiche-flou.webp"; // 60 × 85 px : elle est très floutée, inutile d'en charger une grande
import afficheWebp from "../assets/affiche-pbp2027.webp";

// Mise en page commune des pages d'accès (connexion, inscription, mot de passe) : l'affiche
// officielle de Paris-Brest-Paris 2027 à gauche (en tête sur téléphone), la carte à droite.
export function AuthLayout({ children }: { children: ReactNode }) {
  const posterArea = useRef<HTMLElement>(null);
  return (
    <main className="auth-split">
      {/* Affiche nette au premier plan, et floutée en fond pour que le panneau prenne
          exactement ses couleurs, quel que soit le format d'écran. */}
      <aside className="auth-poster" ref={posterArea} style={{ ["--poster" as string]: `url(${afficheFlou})` }}>
        <PosterTilt area={posterArea}>
          <picture>
            <source srcSet={afficheWebp} type="image/webp" />
            <img
              src={afficheJpg}
              width={600}
              height={848}
              decoding="async"
              alt="Affiche officielle de Paris-Brest-Paris Randonneur 2027, 21e édition, du 22 au 26 août 2027"
            />
          </picture>
          <PosterAnimation />
        </PosterTilt>
        <p className="auth-poster-credit">Affiche officielle · Audax Club Parisien</p>
      </aside>
      <section className="auth-side">
        <div className="auth-card">{children}</div>
      </section>
    </main>
  );
}
