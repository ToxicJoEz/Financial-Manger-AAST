-- One-time fill: every employee gets the umbrella courses of the cycles they teach or have taught (rejected cycle
-- requests left out), with the highest hourly rate they were given for that course as their usual rate.
-- Only adds: courses already on an employee's list keep their rate; one with no rate yet gets the highest one.
-- Rates are in piasters on both sides.
INSERT INTO "InstructorCourseRate" ("id", "instructorId", "courseId", "hourlyRate", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, a."instructorId", c."parentCourseId", MAX(a."hourlyRate"), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "CourseInstructor" a
JOIN "Cycle" c ON c."id" = a."courseId"
WHERE c."approvalStatus" <> 'REJECTED'
GROUP BY a."instructorId", c."parentCourseId"
ON CONFLICT ("instructorId", "courseId")
DO UPDATE SET "hourlyRate" = EXCLUDED."hourlyRate", "updatedAt" = CURRENT_TIMESTAMP
WHERE "InstructorCourseRate"."hourlyRate" IS NULL;
