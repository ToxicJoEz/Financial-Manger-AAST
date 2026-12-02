-- Online is a tag on a cycle or a placement test, inside its branch. Adds only; existing rows are not online.
ALTER TABLE "Cycle" ADD COLUMN "isOnline" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PlacementTest" ADD COLUMN "isOnline" BOOLEAN NOT NULL DEFAULT false;
