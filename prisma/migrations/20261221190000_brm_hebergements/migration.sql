-- Plusieurs logements par dossier (veille, mi-parcours, arrivée…).
-- Rien n'est supprimé : les anciennes colonnes hebergement* de BrmDossier restent en place
-- (copie de sécurité) et leur contenu est recopié comme premier logement.

-- CreateTable
CREATE TABLE "BrmHebergement" (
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BrmHebergement_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "BrmDossier" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "BrmHebergement_dossierId_position_idx" ON "BrmHebergement"("dossierId", "position");

-- Reprise : un premier logement pour chaque dossier qui avait un hébergement renseigné
-- ou des pièces d'hébergement. Identifiant déterministe dérivé du dossier.
INSERT INTO "BrmHebergement" ("id", "dossierId", "position", "nom", "adresse", "lat", "lon", "arrivee", "depart", "lien", "ref", "annulation", "notes", "createdAt", "updatedAt")
SELECT 'heb' || "id", "id", 0, "hebergementNom", "hebergementAdresse", "hebergementLat", "hebergementLon", "hebergementArrivee", "hebergementDepart", "hebergementLien", "hebergementRef", "hebergementAnnulation", "hebergementNotes", "createdAt", "updatedAt"
FROM "BrmDossier" d
WHERE "hebergementNom" IS NOT NULL OR "hebergementAdresse" IS NOT NULL OR "hebergementArrivee" IS NOT NULL
   OR "hebergementDepart" IS NOT NULL OR "hebergementLien" IS NOT NULL OR "hebergementRef" IS NOT NULL
   OR "hebergementAnnulation" IS NOT NULL OR "hebergementNotes" IS NOT NULL
   OR EXISTS (SELECT 1 FROM "BrmDossierFile" f WHERE f."dossierId" = d."id" AND f."kind" = 'hebergement');

-- RedefineTables (ajout de hebergementId avec sa clé étrangère)
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_BrmDossierFile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "dossierId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileMimeType" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "hebergementId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BrmDossierFile_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "BrmDossier" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BrmDossierFile_hebergementId_fkey" FOREIGN KEY ("hebergementId") REFERENCES "BrmHebergement" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_BrmDossierFile" ("createdAt", "dossierId", "fileMimeType", "fileName", "filePath", "id", "kind", "hebergementId")
SELECT "createdAt", "dossierId", "fileMimeType", "fileName", "filePath", "id", "kind",
       CASE WHEN "kind" = 'hebergement' THEN 'heb' || "dossierId" ELSE NULL END
FROM "BrmDossierFile";
DROP TABLE "BrmDossierFile";
ALTER TABLE "new_BrmDossierFile" RENAME TO "BrmDossierFile";
CREATE INDEX "BrmDossierFile_dossierId_createdAt_idx" ON "BrmDossierFile"("dossierId", "createdAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
