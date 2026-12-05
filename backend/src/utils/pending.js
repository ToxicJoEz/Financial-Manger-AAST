import prisma from '../db/prisma.js';
import { moneyMinor } from './numbers.js';
import { paymentFields } from './studentProfile.js';
import { assertPrivateSeat, allowsNoLevel } from './privateCourses.js';
import { appendPayment } from './paymentLedger.js';
import { assertCyclesChangeable } from './cycleLock.js';
import { canSeePayroll, branchScopeOf, visibleBranchesOf } from './access.js';

// Pending students: students waiting for a course, and moving them into one. Money paid while waiting stays HELD
// (outside income totals) until the student joins a course; it then becomes that enrollment's tuition, so it counts
// once, in the course's start month. See PendingStudent / PendingPayment in schema.prisma.
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
const isMod = user => user?.role === 'admin' || user?.role === 'mod';
export const mayHandleMoney = isMod;

// Branches this person works with (null: all).
export const pendingBranches = user => (canSeePayroll(user) ? null : visibleBranchesOf(user) || []);
export function assertBranch(user, branch) {
  const allowed = pendingBranches(user);
  if (allowed && !allowed.includes(branch)) fail(`You can only work with ${allowed.join(', ') || 'your branch'}.`, 403);
}

// What was paid when the student was added: PAID with an amount, EXEMPT (0) or LATER. Only mods handle money; users'
// additions are always "pay later".
export function readPlan(body, user) {
  if (!isMod(user)) return { plan: 'LATER' };
  const plan = body.plan || 'LATER';
  if (!['PAID', 'EXEMPT', 'LATER'].includes(plan)) fail('Choose paid, exempt or pay later.');
  if (plan !== 'PAID') return { plan };
  const amountMinor = moneyMinor(body.amount, 'Amount paid');
  if (amountMinor <= 0n) fail('Enter the amount paid, or choose Exempt or Pay later.');
  return { plan, amountMinor, ...paymentFields(body) };
}

export async function recordPayment(pending, student, money, user) {
  return prisma.pendingPayment.create({
    data: {
      pendingStudentId: pending.id,
      studentId: student.id,
      studentName: student.name,
      branch: pending.branch,
      amountMinor: money.amountMinor,
      paymentMethod: money.paymentMethod,
      receiptNumber: money.receiptNumber,
      recordedBy: user.username
    }
  });
}

// How a student's tuition is set when they join a course. Paid the whole fee: full. Otherwise the placer chooses:
// FULL (the rest is still owed), DISCOUNTED (the fee becomes what they paid, or the amount given) or EXEMPT.
export function termsFor(paidMinor, feeMinor, choice = {}) {
  const type = choice.tuitionType || (paidMinor === feeMinor ? 'FULL' : null);
  if (paidMinor > feeMinor)
    fail(`Paid ${Number(paidMinor) / 100} EGP, more than this course's ${Number(feeMinor) / 100} EGP fee. Choose another course or refund the difference first.`);
  if (!type) fail('Choose full, discounted or exempt for each student whose payment differs from the fee.');
  if (type === 'FULL') return { customFee: null, tuitionType: 'FULL' };
  if (type === 'EXEMPT') {
    if (paidMinor > 0n) fail('A student who paid cannot be exempt. Choose full or discounted.');
    return { customFee: 0, tuitionType: 'EXEMPT' };
  }
  if (type !== 'DISCOUNTED') fail('Choose full, discounted or exempt.');
  const fee = paidMinor > 0n ? paidMinor : moneyMinor(choice.customFee, 'Discounted fee');
  if (fee <= 0n || fee >= feeMinor) fail('A discounted fee is above 0 and below the standard fee.');
  return { customFee: Number(fee) / 100, tuitionType: 'DISCOUNTED' };
}

const held = pending => (pending.payment?.status === 'HELD' ? pending.payment : null);

// Puts one pending student (or a tested student) into a course. Tested students join unpaid, as when placing from a
// test today; pending students bring what they paid while waiting.
export async function placeOne(cycle, item, user) {
  if (cycle.archivedAt || cycle.isFinished) fail(`${cycle.name} is archived or completed. Choose an open course.`, 409);
  let student, pending = null, test = null;
  if (item.pendingId) {
    pending = await prisma.pendingStudent.findUnique({ where: { id: String(item.pendingId) }, include: { payment: true, student: true } });
    if (!pending || pending.status !== 'WAITING') fail('A selected student is no longer waiting. Refresh and try again.', 409);
    assertBranch(user, pending.branch);
    student = pending.student;
  } else if (item.testId) {
    test = await prisma.placementTest.findUnique({ where: { id: String(item.testId) }, include: { student: true } });
    if (!test || test.droppedAt) fail('A selected tested student is no longer pending. Refresh and try again.', 409);
    assertBranch(user, test.branch);
    student = test.student;
  } else fail('Choose the students to place.');
  if (student.deletedAt) fail(`${student.name} is archived. Restore them first.`, 409);
  if (await prisma.enrollment.findUnique({ where: { courseId_studentId: { courseId: cycle.id, studentId: student.id } } }))
    fail(`${student.name} is already in ${cycle.name}.`, 409);
  await assertPrivateSeat(cycle);
  const money = pending && held(pending);
  const feeMinor = moneyMinor(cycle.courseFee);
  const paidMinor = money ? money.amountMinor : 0n;
  // Tested students and "pay later" join unpaid at the standard fee unless the placer chose otherwise.
  const choice = item.tuitionType ? item : pending?.plan === 'EXEMPT' ? { tuitionType: 'EXEMPT' } : money ? item : { tuitionType: 'FULL' };
  const terms = termsFor(paidMinor, feeMinor, choice);
  const enrollment = await prisma.enrollment.create({
    data: { courseId: cycle.id, studentId: student.id, amountPaid: 0, customFee: terms.customFee }
  });
  if (money) {
    // The money becomes this enrollment's tuition: one payment entry, dated when it was paid and recorded by whoever
    // took it, so a branch mod's payment still goes through Checks once (a check already made carries over).
    const entry = await appendPayment(enrollment, cycle, student, { username: money.recordedBy }, {
      amountMinor: money.amountMinor,
      kind: 'PAYMENT',
      note: 'Paid while waiting for a course.',
      idempotencyKey: `pending:${money.id}`,
      occurredAt: money.paidAt,
      paymentMethod: money.paymentMethod,
      receiptNumber: money.receiptNumber
    });
    await prisma.pendingPayment.update({
      where: { id: money.id },
      data: { status: 'APPLIED', enrollmentId: enrollment.id, paymentEntryId: entry.id, closedAt: new Date(), closedBy: user.username }
    });
    const check = await prisma.moneyCheck.findUnique({ where: { kind_recordId: { kind: 'PENDING', recordId: money.id } } });
    if (check) {
      const { paymentFingerprintOf } = await import('../controllers/moneyCheckController.js');
      const stored = await prisma.paymentEntry.findUnique({ where: { id: entry.id } });
      await prisma.moneyCheck.create({
        data: { kind: 'PAYMENT', recordId: entry.id, branch: cycle.branch, fingerprint: paymentFingerprintOf(stored), note: check.note, checkedBy: check.checkedBy, checkedAt: check.checkedAt }
      });
      await prisma.moneyCheck.delete({ where: { id: check.id } });
    }
  }
  if (pending)
    await prisma.pendingStudent.update({ where: { id: pending.id }, data: { status: 'PLACED', placedCycleId: cycle.id, placedAt: new Date() } });
  // Anything else this student waits for on the same umbrella is done too (no money on it, or it would be refused).
  return { student, enrollment, terms, paid: Number(paidMinor) / 100 };
}

// Places several students into one course (an existing one, or one just created). Branch mods only in their branch,
// on courses whose students they may still change.
export async function placeMany(cycleId, items, user) {
  if (!Array.isArray(items) || !items.length || items.length > 200) fail('Choose the students to place.');
  const cycle = await prisma.cycle.findUnique({ where: { id: String(cycleId) }, include: { parentCourse: true } });
  if (!cycle) fail('Course not found.', 404);
  assertBranch(user, cycle.branch);
  await assertCyclesChangeable(user, [cycle.id], 'students');
  const placed = [];
  for (const item of items) placed.push(await placeOne(cycle, item, user));
  return { cycle, placed };
}

// A student joining a course the normal way (enroll window, next level) while they wait for that umbrella: no money
// on the waiting entry, it simply ends; with money, they must be placed from Pending students so it is not lost.
export async function closeWaitingFor(studentId, cycle) {
  const waiting = await prisma.pendingStudent.findMany({
    where: { studentId, parentCourseId: cycle.parentCourseId, status: 'WAITING' },
    include: { payment: true, student: { select: { name: true } } }
  });
  if (waiting.some(held))
    fail(`${waiting[0].student.name} paid while waiting for this course. Place them from Students → Pending students so the payment moves with them.`, 409);
  if (waiting.length)
    await prisma.pendingStudent.updateMany({
      where: { id: { in: waiting.map(w => w.id) } },
      data: { status: 'PLACED', placedCycleId: cycle.id, placedAt: new Date() }
    });
}

// The next level of a finished course: same umbrella and branch, one level up.
export async function nextLevelOf(cycleId, studentId) {
  const cycle = await prisma.cycle.findUnique({ where: { id: String(cycleId || '') }, include: { parentCourse: true } });
  if (!cycle) fail('Course not found.', 404);
  if (!cycle.isFinished) fail(`${cycle.name} is not finished yet.`, 409);
  if (cycle.cycleNumber == null || allowsNoLevel(cycle.parentCourse))
    fail(`${cycle.parentCourse.name} has no levels. Use "Add to waiting list" instead.`);
  const enrolled = await prisma.enrollment.findFirst({ where: { courseId: cycle.id, studentId, deletedAt: null } });
  if (!enrolled) fail('This student was not in that course.', 404);
  return { parentCourseId: cycle.parentCourseId, branch: cycle.branch, level: cycle.cycleNumber + 1, fromCycleId: cycle.id };
}

export const branchModOnly = user => Boolean(branchScopeOf(user));
