-- Courses left under the old Online branch go to the archive, where only admins can change or move them. Nothing is
-- deleted. archivedBy marks the ones archived here, so moving one to a real branch brings it back.
UPDATE "Cycle" SET "archivedAt" = CURRENT_TIMESTAMP, "archivedBy" = 'online-branch-retired'
  WHERE "branch" = 'ONLINE-OLD' AND "archivedAt" IS NULL;
