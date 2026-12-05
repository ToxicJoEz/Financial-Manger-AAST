-- Pending students (waiting lists and next-level registrations), money paid while waiting, and dropping tested
-- students from the pending list. Adds only.
ALTER TABLE "PlacementTest" ADD COLUMN "droppedAt" TIMESTAMP(3), ADD COLUMN "droppedBy" TEXT, ADD COLUMN "dropReason" TEXT;

CREATE TABLE "PendingStudent" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "parentCourseId" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "level" INTEGER,
    "note" TEXT,
    "fromCycleId" TEXT,
    "placementTestId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "plan" TEXT NOT NULL DEFAULT 'LATER',
    "placedCycleId" TEXT,
    "placedAt" TIMESTAMP(3),
    "droppedAt" TIMESTAMP(3),
    "droppedBy" TEXT,
    "dropReason" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PendingStudent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PendingStudent_status_branch_idx" ON "PendingStudent"("status", "branch");
CREATE INDEX "PendingStudent_studentId_idx" ON "PendingStudent"("studentId");
ALTER TABLE "PendingStudent" ADD CONSTRAINT "PendingStudent_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PendingStudent" ADD CONSTRAINT "PendingStudent_parentCourseId_fkey" FOREIGN KEY ("parentCourseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PendingPayment" (
    "id" TEXT NOT NULL,
    "pendingStudentId" TEXT,
    "studentId" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "paymentMethod" TEXT NOT NULL DEFAULT 'UNSPECIFIED',
    "receiptNumber" TEXT,
    "status" TEXT NOT NULL DEFAULT 'HELD',
    "enrollmentId" TEXT,
    "paymentEntryId" TEXT,
    "recordedBy" TEXT NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PendingPayment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PendingPayment_pendingStudentId_key" ON "PendingPayment"("pendingStudentId");
CREATE INDEX "PendingPayment_branch_status_idx" ON "PendingPayment"("branch", "status");
ALTER TABLE "PendingPayment" ADD CONSTRAINT "PendingPayment_pendingStudentId_fkey" FOREIGN KEY ("pendingStudentId") REFERENCES "PendingStudent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
