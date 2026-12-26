import { PrismaClient } from "@prisma/client";

// Attente maximale quand la base est occupée. Prisma abandonne au bout de 5 s par défaut :
// trop court sur le disque d'un NAS pendant une sauvegarde ou la construction de l'image.
const DB_WAIT_SECONDS = 30;

export function withDbWait(url: string): string {
  if (!url.startsWith("file:") || /[?&]socket_timeout=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}socket_timeout=${DB_WAIT_SECONDS}`;
}

if (process.env.DATABASE_URL) process.env.DATABASE_URL = withDbWait(process.env.DATABASE_URL);

export const prisma = new PrismaClient();

// Mode WAL : les lectures (dont la sauvegarde) ne bloquent plus les écritures, et
// inversement. Réglage enregistré dans le fichier de la base, sans effet sur les données.
export async function enableWal(): Promise<string> {
  const rows = await prisma.$queryRawUnsafe<{ journal_mode: string }[]>("PRAGMA journal_mode = WAL");
  return rows[0]?.journal_mode ?? "inconnu";
}

// P1008 : délai dépassé ; P2034 : conflit d'écriture ; sinon verrou SQLite brut.
export function isDbBusy(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "P1008" || code === "P2034") return true;
  return err instanceof Error && /database is locked|failed to respond to a query|SQLITE_BUSY/i.test(err.message);
}

// Pour les écritures à ne pas perdre : nouvel essai si la base était seulement occupée.
export async function retryWhenBusy<T>(run: () => Promise<T>, tries = 3, pauseMs = 1000): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await run();
    } catch (err) {
      if (n >= tries || !isDbBusy(err)) throw err;
      await new Promise((r) => setTimeout(r, pauseMs * n));
    }
  }
}
