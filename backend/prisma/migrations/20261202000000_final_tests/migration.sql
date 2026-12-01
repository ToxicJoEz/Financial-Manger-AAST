-- Final tests: one per cycle (maximum score, submitted or not) and each student's score. Adds only.
-- CreateTable
CREATE TABLE "FinalTest" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "maxScore" DOUBLE PRECISION,
    "submittedAt" TIMESTAMP(3),
    "submittedBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinalTest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinalTestScore" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "absent" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "enteredBy" TEXT NOT NULL,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinalTestScore_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FinalTest_courseId_key" ON "FinalTest"("courseId");

-- CreateIndex
CREATE INDEX "FinalTestScore_studentId_idx" ON "FinalTestScore"("studentId");

-- CreateIndex
CREATE UNIQUE INDEX "FinalTestScore_courseId_studentId_key" ON "FinalTestScore"("courseId", "studentId");

-- AddForeignKey
ALTER TABLE "FinalTest" ADD CONSTRAINT "FinalTest_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Cycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalTestScore" ADD CONSTRAINT "FinalTestScore_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Cycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalTestScore" ADD CONSTRAINT "FinalTestScore_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

