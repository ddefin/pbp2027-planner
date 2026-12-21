-- Équipe d'un brevet (partage entre randonneurs invités). Uniquement des ajouts : aucune
-- donnée existante n'est modifiée ni supprimée.

-- CreateTable
CREATE TABLE "BrmEquipe" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "catalogEventId" TEXT NOT NULL,
    "rdvDate" DATETIME,
    "rdvHeure" TEXT,
    "rdvLieu" TEXT,
    "departHeure" TEXT,
    "departAdresse" TEXT,
    "transport" TEXT,
    "notes" TEXT,
    "updatedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "BrmEquipeMembre" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "equipeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "catalogEventId" TEXT NOT NULL,
    "addedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BrmEquipeMembre_equipeId_fkey" FOREIGN KEY ("equipeId") REFERENCES "BrmEquipe" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BrmEquipeMembre_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "BrmEquipe_catalogEventId_idx" ON "BrmEquipe"("catalogEventId");
CREATE INDEX "BrmEquipeMembre_equipeId_idx" ON "BrmEquipeMembre"("equipeId");
CREATE UNIQUE INDEX "BrmEquipeMembre_userId_catalogEventId_key" ON "BrmEquipeMembre"("userId", "catalogEventId");

-- RedefineTables (nouvelles colonnes avec clé étrangère : equipeId ; uploadedById)
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_BrmHebergement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "dossierId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "libelle" TEXT,
    "nom" TEXT,
    "adresse" TEXT,
    "lat" REAL,
    "lon" REAL,
    "arrivee" DATETIME,
    "depart" DATETIME,
    "lien" TEXT,
    "ref" TEXT,
    "annulation" TEXT,
    "notes" TEXT,
    "equipeId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BrmHebergement_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "BrmDossier" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BrmHebergement_equipeId_fkey" FOREIGN KEY ("equipeId") REFERENCES "BrmEquipe" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_BrmHebergement" ("adresse", "annulation", "arrivee", "createdAt", "depart", "dossierId", "id", "lat", "libelle", "lien", "lon", "nom", "notes", "position", "ref", "updatedAt") SELECT "adresse", "annulation", "arrivee", "createdAt", "depart", "dossierId", "id", "lat", "libelle", "lien", "lon", "nom", "notes", "position", "ref", "updatedAt" FROM "BrmHebergement";
DROP TABLE "BrmHebergement";
ALTER TABLE "new_BrmHebergement" RENAME TO "BrmHebergement";
CREATE INDEX "BrmHebergement_dossierId_position_idx" ON "BrmHebergement"("dossierId", "position");
CREATE INDEX "BrmHebergement_equipeId_idx" ON "BrmHebergement"("equipeId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- AlterTable (colonne simple, sans clé étrangère)
ALTER TABLE "BrmDossierFile" ADD COLUMN "uploadedById" TEXT;
