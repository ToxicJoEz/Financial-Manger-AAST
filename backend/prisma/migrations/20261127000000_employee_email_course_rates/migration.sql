-- Employees: an email address, and the umbrella courses they teach with their usual hourly rate for each
-- (suggested when the employee is put on a cycle of that course). Additive only.
ALTER TABLE "Instructor" ADD COLUMN "email" TEXT;

CREATE TABLE "InstructorCourseRate" (
    "id" TEXT NOT NULL,
    "instructorId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "hourlyRate" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InstructorCourseRate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InstructorCourseRate_instructorId_courseId_key" ON "InstructorCourseRate"("instructorId", "courseId");
CREATE INDEX "InstructorCourseRate_courseId_idx" ON "InstructorCourseRate"("courseId");
ALTER TABLE "InstructorCourseRate" ADD CONSTRAINT "InstructorCourseRate_instructorId_fkey" FOREIGN KEY ("instructorId") REFERENCES "Instructor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InstructorCourseRate" ADD CONSTRAINT "InstructorCourseRate_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
