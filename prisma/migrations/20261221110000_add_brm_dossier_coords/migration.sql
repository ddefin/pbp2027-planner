-- Coordonnées de l'hébergement (renseignées par la recherche d'adresse) : lien « Itinéraire ».
-- AlterTable
ALTER TABLE "BrmDossier" ADD COLUMN "hebergementLat" REAL;
ALTER TABLE "BrmDossier" ADD COLUMN "hebergementLon" REAL;
