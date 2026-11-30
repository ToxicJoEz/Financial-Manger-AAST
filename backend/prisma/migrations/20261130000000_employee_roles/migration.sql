-- Employee roles (comma-separated; for now only INSTRUCTOR). Everyone who teaches or has taught a cycle is an
-- instructor. Adds a column and fills it; nothing else changes.
ALTER TABLE "Instructor" ADD COLUMN "roles" TEXT NOT NULL DEFAULT '';
UPDATE "Instructor" SET "roles" = 'INSTRUCTOR'
WHERE "id" IN (SELECT DISTINCT "instructorId" FROM "CourseInstructor");
