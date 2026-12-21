-- « Mon dossier » d'un BRM : coffre privé (inscription, hébergement, pièces jointes).

-- CreateTable
CREATE TABLE "BrmDossier" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "brmEventId" TEXT NOT NULL,
    "inscriptionStatut" TEXT NOT NULL DEFAULT 'a-faire',
    "inscriptionLien" TEXT,
    "inscriptionNumero" TEXT,
    "inscriptionNotes" TEXT,
    "hebergementNom" TEXT,
    "hebergementAdresse" TEXT,
    "hebergementArrivee" DATETIME,
    "hebergementDepart" DATETIME,
    "hebergementLien" TEXT,
    "hebergementRef" TEXT,
    "hebergementAnnulation" TEXT,
    "hebergementNotes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BrmDossier_brmEventId_fkey" FOREIGN KEY ("brmEventId") REFERENCES "BrmEvent" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BrmDossierFile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "dossierId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileMimeType" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BrmDossierFile_dossierId_fkey" FOREIGN KEY ("dossierId") REFERENCES "BrmDossier" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "BrmDossier_brmEventId_key" ON "BrmDossier"("brmEventId");

-- CreateIndex
CREATE INDEX "BrmDossierFile_dossierId_createdAt_idx" ON "BrmDossierFile"("dossierId", "createdAt");
