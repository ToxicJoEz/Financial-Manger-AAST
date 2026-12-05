# AAST Course Management

An academy management app: courses (cycles), students, tuition and books, employees and payroll, branch money
checks, placement tests, instructor attendance and final tests. React/Vite frontend, Express + Prisma backend,
PostgreSQL. Deployed on Vercel with Neon.

## Hard rules

- **The live site has real data.** Never touch production: no scripts, seeds, resets, wipes or test logins
  against it. Everything runs on the local database (127.0.0.1:55432, `finance` / `finance_test`). Check
  `backend/.env` points there before any script.
- **Every push to `main` deploys and runs `prisma migrate deploy` on production.** Before pushing, look at
  new migrations. Migrations that only add things are fine to mention. Anything that updates, moves or deletes
  existing rows needs the user's explicit OK, and must be said plainly before the push.
- Commit or push only when the user says so. Run `npm --prefix backend test` and the frontend build first.
- Log every new action in the activity log (see "Activity log" below).
- The user is not a developer. Explain things in plain words, short. Say what is not pushed or not verified.

## Running locally

- `start_app.bat`: frees its own leftover servers (`scripts/free-ports.ps1`), starts Postgres, migrates,
  then the backend (5000) and frontend (5175).
- `phone_preview.bat` (`scripts/phone-preview.ps1`): builds the frontend, `vite preview` on 4175, Cloudflare
  quick tunnel for a phone link. Remembers its backend PID in `%TEMP%\aast-phone-backend.pid`.
- `reset_test_data.bat`: wipes and reseeds local sample data (asks to type RESET).
- `.claude/launch.json` has `backend` (5000) and `frontend` (5175) for the preview browser.
- Local Postgres: `npm --prefix backend run db:start`. Start it detached from a shell that won't be killed.
- Prisma generate fails with EPERM while a server holds the engine DLL: stop the 5000 server first.
- If you start a server on 5000 yourself, stop it when done (the user's start file needs the port).

## Commands

- Tests: `npm --prefix backend test` (about 3 minutes). Integration tests are `backend/test/fixtures/*Workflow.js`,
  each listed in `backend/test/deployment.test.js` and run in a throwaway schema of `finance_test`.
  Accounts in fixtures: `Youssef Wael` (main mod), `main-admin` (admin), `Joe` (user), password
  `IsolatedDemoTest!123`. Seed: `backend/test/fixtures/seed.js`.
- Frontend build: `npm --prefix frontend run build`.
- Migrations: add a new folder in `backend/prisma/migrations/<timestamp>_<name>/migration.sql` and update
  `schema.prisma`. Apply locally with `npx prisma migrate deploy` (from `backend`). Never edit applied ones.

## Layout

- `backend/src/app.js`: route mounting (`/api/cycles` = cycles, `/api/courses` = umbrellas, `/api/my` =
  instructor app, `/api/finances` = income, checks and payroll, `/api/placements`, `/api/employees`, and so on).
  `src/vercel.js` is the Vercel entry.
- `backend/src/controllers/`: one per area. The biggest is `courseController.js` (cycles: list filters,
  create, edit, next level, employees, completion).
- `backend/src/utils/`: shared rules. Key ones: `access.js` (roles), `cycleLock.js` (branch mod locks),
  `oldOnline.js`, `moneyLock.js`, `incomeData.js`, `exportData.js`, `testPayments.js`, `privateCourses.js`
  (naming, levels), `auditEvent.js` (activity log routes).
- `backend/src/db/prisma.js`: Prisma client with the money layer and `atomic()`.
- `frontend/src/pages/`: one per screen. `Courses.jsx` is the cycle list and its forms. `MyCourses.jsx` is
  the instructor phone app.
- `frontend/src/components/courses/CourseDetail.jsx`: cycle details (tabs: Employees, Students, Attendance,
  Final test).
- `frontend/src/Constants.js`: branch lists, filled live from the server. `utils/access.js` mirrors the backend roles.
- Styles: `frontend/src/styles/_*.scss`, one per area.

## Domain words

- **Umbrella** = `Course` (KET, PET, IELTS…), in the **Group** or **Private** section, open for some branches
  (`Course.branches`). New cycles can only use branches the umbrella is open for.
- **Cycle** = one running class (`Cycle`), named "KET 3 - November 2026". It belongs to exactly one branch and can be
  marked **Online** (`isOnline`, a tag, no room). Levels link with `previousCycleId`/`chainId` and must stay in one branch.
  Exam umbrellas (IELTS, CEPT, TOEFL, PTE) can have no level.
- **Branches** are data (`Branch` table, codes like FOUAD). Online is **not** a branch any more. Old Online cycles
  sit archived under `ONLINE-OLD` ("Online - old"): only admins can change or move them.
- Private cycles hold at most 3 students.

## Roles

- **admin** and **main mod** (a `mod` with no `branchScope`) are "managers": everything, payroll, Checks. Test with
  `canSeePayroll(user)`.
- **Branch mod**: a `mod` with `branchScope`. Sees only their branch. Changes only cycles they created, until the
  main mod approves (details lock) or checks money (students lock). They can always create the next level and
  request employee changes in their branch. Their new cycles wait for approval. Money they record goes to Checks.
- **user**: view only, for their assigned branches. With `canPlacementTest` they enter placement results.
- **instructor**: an account linked to an employee. Sees only `/my-courses` (attendance, final test).

## Money

- Stored as whole piasters. The layer in `db/moneyStorage.js` converts fields named in `MONEY_FIELDS`
  (courseFee, amountPaid…) to and from EGP. Ledger columns ending in `Minor` are BigInt piasters already.
- Tuition is paid in one go: full, discounted or exempt. Every payment is a `PaymentEntry` (with reversals).
- Income counts by the cycle's start month; placement test money (`TestPayment`) by the month it was paid.
- Checks (`MoneyCheck`, kinds PAYMENT, BOOK, TEST) list money recorded by branch mods, with a fingerprint so a
  later change shows as "Changed after check".

## Code patterns

- Wrap every write handler in `atomic()`: a Serializable transaction, retried 3 times on conflicts. Handlers must
  rethrow serialization errors.
- Errors: throw `Object.assign(new Error(message), { status })`. Messages are shown to the user, in plain English.
- Activity log: add a route line to `ROUTE_ACTIONS` in `utils/auditEvent.js`, and call
  `logAction(action, description, username)` for a readable description.
- Cycle routes run `cycleInBranch` (`router.param('id')`): branch visibility and branch mod locks.
- Comments explain the rule in plain words, as the existing code does.
- Big multi-file edits: a Python script in the scratchpad with exact-match replacements (assert each matches
  once) works well. Keep CRLF files as CRLF.

## Checking in the browser

Make a short local token with a small Node script (inside `backend`, using `jsonwebtoken`, `JWT_SECRET` and the
user's id), put it in `localStorage.token`, and use the preview browser. Local accounts: `Youssef Wael`
(main mod), `main-admin` (admin), `marwa` (Fouad mod), `test11` and `Ahmed-Ibrahim` (instructors). Remove the
token and any test records afterwards.

## Notifications

- Requests from branch mods and users (a new cycle, add / replace / remove an employee, close hours) wait in ONE
  "course review" per course for admins and the main mod (`COURSE_REVIEW`, `utils/courseReview.js`
  `refreshReview`). The review screen (`CourseReviewDialog.jsx`, `/api/reviews/:cycleId`) accepts, changes, rejects
  or leaves each item; rejecting a new cycle rejects everything on it.
- Whoever asked gets one answer per review (`REVIEW_RESULT`), with changes in a few words. They can change or
  withdraw a request while it waits (`PUT` / `DELETE /api/assignments/:id`).
- A new running cycle (made by a manager, or approved) is announced (`COURSE_STARTED`) to its branch's mods and users
  and its instructors with an account, never to its creator, admins or the main mod. Excel imports: one per cycle.
- Checks, placement tests and final tests send no notifications. Older notification types (CYCLE_REQUEST,
  ASSIGNMENT_REQUEST…) still exist in the live data and still display.

## Pending students

- Students → Pending students (`components/pending/`, `/api/pending`, `utils/pending.js`): students waiting for a
  course (`PendingStudent`: NEXT_LEVEL from a finished course, or WAITING list, also straight after a test) grouped by
  umbrella / branch / level, and tested students not placed (from `PlacementTest`), plus a Dropped sub-tab.
- Placing: `placeMany` (existing course) or `pendingItems` on `POST /cycles` (new course, from the Pending tab or
  Create next level, which pre-ticks students waiting for that level).
- Money paid while waiting (`PendingPayment`): HELD is outside income totals; placing turns it into the enrollment's
  tuition payment (counted in the course's start month) and carries any check over. KEPT (dropped, not refunded)
  counts in the month paid; REFUNDED counts nowhere. Only mods handle this money. Never count it twice.
- The normal enroll window refuses a student who paid while waiting for that umbrella (place them from Pending).
