-- Online is a tag inside each branch, not a branch. Nothing is deleted: anything still recorded under ONLINE is kept
-- as history under ONLINE-OLD ("Online - old"). With nothing there, the branch is simply removed.
UPDATE "Cycle" SET "branch" = 'ONLINE-OLD' WHERE "branch" = 'ONLINE';
UPDATE "PlacementTest" SET "branch" = 'ONLINE-OLD' WHERE "branch" = 'ONLINE';
UPDATE "TestPayment" SET "branch" = 'ONLINE-OLD' WHERE "branch" = 'ONLINE';
UPDATE "PayrollRecord" SET "branch" = 'ONLINE-OLD' WHERE "branch" = 'ONLINE';
UPDATE "PayrollEarning" SET "branch" = 'ONLINE-OLD' WHERE "branch" = 'ONLINE';
UPDATE "MoneyCheck" SET "branch" = 'ONLINE-OLD' WHERE "branch" = 'ONLINE';
-- A mod of the Online branch keeps their account and sees only the old records (never every branch).
UPDATE "User" SET "branchScope" = 'ONLINE-OLD' WHERE "branchScope" = 'ONLINE';

-- It leaves the branch lists of umbrellas, employees and users.
UPDATE "Course" SET "branches" = array_to_string(array_remove(string_to_array("branches", ','), 'ONLINE'), ',')
  WHERE 'ONLINE' = ANY (string_to_array("branches", ','));
UPDATE "Instructor" SET "branches" = array_to_string(array_remove(string_to_array("branches", ','), 'ONLINE'), ',')
  WHERE 'ONLINE' = ANY (string_to_array("branches", ','));
UPDATE "User" SET "branches" = NULLIF(array_to_string(array_remove(string_to_array("branches", ','), 'ONLINE'), ','), '')
  WHERE 'ONLINE' = ANY (string_to_array("branches", ','));

INSERT INTO "Branch" ("code", "name", "color", "sortOrder", "deletedAt", "deletedBy", "createdAt")
  SELECT 'ONLINE-OLD', 'Online - old', "color", "sortOrder", CURRENT_TIMESTAMP, 'system', "createdAt"
  FROM "Branch"
  WHERE "code" = 'ONLINE'
    AND (
      EXISTS (SELECT 1 FROM "Cycle" WHERE "branch" = 'ONLINE-OLD')
      OR EXISTS (SELECT 1 FROM "PlacementTest" WHERE "branch" = 'ONLINE-OLD')
      OR EXISTS (SELECT 1 FROM "TestPayment" WHERE "branch" = 'ONLINE-OLD')
      OR EXISTS (SELECT 1 FROM "PayrollRecord" WHERE "branch" = 'ONLINE-OLD')
      OR EXISTS (SELECT 1 FROM "PayrollEarning" WHERE "branch" = 'ONLINE-OLD')
      OR EXISTS (SELECT 1 FROM "User" WHERE "branchScope" = 'ONLINE-OLD')
    )
  ON CONFLICT ("code") DO NOTHING;
DELETE FROM "Branch" WHERE "code" = 'ONLINE';
