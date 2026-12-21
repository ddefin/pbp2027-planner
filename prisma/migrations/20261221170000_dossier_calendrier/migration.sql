-- « Mon dossier » aussi pour les BRM du calendrier (userId + catalogEventId) :
-- brmEventId devient facultatif, d'où la reconstruction de la table.
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_BrmDossier" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "brmEventId" TEXT,
    "userId" TEXT,
    "catalogEventId" TEXT,
    "inscriptionStatut" TEXT NOT NULL DEFAULT 'a-faire',
    "inscriptionLien" TEXT,
    "inscriptionNumero" TEXT,
    "inscriptionNotes" TEXT,
    "hebergementNom" TEXT,
    "hebergementAdresse" TEXT,
    "hebergementLat" REAL,
    "hebergementLon" REAL,
    "hebergementArrivee" DATETIME,
    "hebergementDepart" DATETIME,
    "hebergementLien" TEXT,
    "hebergementRef" TEXT,
    "hebergementAnnulation" TEXT,
    "hebergementNotes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BrmDossier_brmEventId_fkey" FOREIGN KEY ("brmEventId") REFERENCES "BrmEvent" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BrmDossier_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_BrmDossier" ("brmEventId", "createdAt", "hebergementAdresse", "hebergementAnnulation", "hebergementArrivee", "hebergementDepart", "hebergementLat", "hebergementLien", "hebergementLon", "hebergementNom", "hebergementNotes", "hebergementRef", "id", "inscriptionLien", "inscriptionNotes", "inscriptionNumero", "inscriptionStatut", "updatedAt") SELECT "brmEventId", "createdAt", "hebergementAdresse", "hebergementAnnulation", "hebergementArrivee", "hebergementDepart", "hebergementLat", "hebergementLien", "hebergementLon", "hebergementNom", "hebergementNotes", "hebergementRef", "id", "inscriptionLien", "inscriptionNotes", "inscriptionNumero", "inscriptionStatut", "updatedAt" FROM "BrmDossier";
DROP TABLE "BrmDossier";
ALTER TABLE "new_BrmDossier" RENAME TO "BrmDossier";
CREATE UNIQUE INDEX "BrmDossier_brmEventId_key" ON "BrmDossier"("brmEventId");
CREATE UNIQUE INDEX "BrmDossier_userId_catalogEventId_key" ON "BrmDossier"("userId", "catalogEventId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
