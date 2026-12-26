-- Lecture des segments : une sortie en échec est mise de côté au lieu de bloquer les suivantes.
ALTER TABLE "StravaActivity" ADD COLUMN "detailTries" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "StravaActivity" ADD COLUMN "detailTriedAt" DATETIME;
