-- CreateTable
CREATE TABLE "HealthGoal" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "targetKg" REAL NOT NULL,
    "startKg" REAL NOT NULL,
    "startAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "weeklyKg" REAL NOT NULL,
    "heightCm" INTEGER NOT NULL,
    CONSTRAINT "HealthGoal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SleepKey" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "tokenHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SleepKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SleepNight" (
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "asleep" INTEGER NOT NULL,

    PRIMARY KEY ("userId", "date"),
    CONSTRAINT "SleepNight_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "SleepKey_tokenHash_key" ON "SleepKey"("tokenHash");
