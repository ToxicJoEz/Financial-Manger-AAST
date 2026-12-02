-- What was paid for each placement test. Adds only.
CREATE TABLE "TestPayment" (
    "id" TEXT NOT NULL,
    "placementTestId" TEXT,
    "studentId" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "paymentMethod" TEXT NOT NULL DEFAULT 'UNSPECIFIED',
    "receiptNumber" TEXT,
    "recordedBy" TEXT NOT NULL,
    "updatedBy" TEXT,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TestPayment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TestPayment_placementTestId_key" ON "TestPayment"("placementTestId");
CREATE INDEX "TestPayment_branch_paidAt_idx" ON "TestPayment"("branch", "paidAt");
ALTER TABLE "TestPayment" ADD CONSTRAINT "TestPayment_placementTestId_fkey" FOREIGN KEY ("placementTestId") REFERENCES "PlacementTest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
