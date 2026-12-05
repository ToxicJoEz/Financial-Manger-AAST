import prisma, { atomic } from '../db/prisma.js';
import { logAction } from '../utils/logger.js';
import { canSeePayroll } from '../utils/access.js';
import { EMPLOYEE_BRANCHES } from '../utils/employees.js';
import { allowsNoLevel, levelFor } from '../utils/privateCourses.js';
import { withPlacement } from './placementController.js';
import { assertBranch, mayHandleMoney, nextLevelOf, pendingBranches, placeMany, readPlan, recordPayment } from '../utils/pending.js';
import { paymentFields } from '../utils/studentProfile.js';
import { moneyMinor } from '../utils/numbers.js';

// Students → Pending students: students waiting for a course (next level, waiting list) and students tested but not
// placed yet; dropping and restoring them; and placing them into a course. Mods (main and branch) act; users only
// view, except the testing office may put a tested student on a waiting list (never with money).
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
const isMod = user => user?.role === 'admin' || user?.role === 'mod';
const send = (res, error, next) => (error.status ? res.status(error.status).json({ error: error.message }) : next(error));
const studentBasics = { id: true, name: true, englishName: true, mobile: true, registrationNumber: true, deletedAt: true };
const money = p => (p ? { id: p.id, amount: Number(p.amountMinor) / 100, paymentMethod: p.paymentMethod, receiptNumber: p.receiptNumber, status: p.status, recordedBy: p.recordedBy, paidAt: p.paidAt } : null);
const view = (row, user) => {
  const { payment, ...rest } = row;
  return mayHandleMoney(user) ? { ...rest, payment: money(payment) } : { ...rest, plan: undefined };
};
const include = {
  student: { select: studentBasics },
  parentCourse: { select: { id: true, name: true, code: true, isPrivate: true } },
  payment: true
};

// Tested students not placed and not dropped, latest test per student, minus those already on a waiting list from it.
async function testedPending(user, { dropped = false } = {}) {
  const allowed = pendingBranches(user);
  const tests = await prisma.placementTest.findMany({
    where: {
      score: { not: null },
      droppedAt: dropped ? { not: null } : null,
      student: { deletedAt: null },
      ...(allowed ? { branch: { in: allowed } } : {})
    },
    include: { student: { select: studentBasics } },
    orderBy: [{ branch: 'asc' }, { testedAt: 'desc' }],
    take: 3000
  });
  if (dropped) return tests;
  const fromTests = new Set(
    (await prisma.pendingStudent.findMany({ where: { placementTestId: { in: tests.map(t => t.id) }, status: { not: 'DROPPED' } }, select: { placementTestId: true } })).map(p => p.placementTestId)
  );
  const seen = new Set();
  return (await withPlacement(tests)).filter(t => !t.placed && !fromTests.has(t.id) && !seen.has(t.studentId) && seen.add(t.studentId));
}

export const listPending = async (req, res, next) => {
  try {
    const allowed = pendingBranches(req.user);
    const scope = allowed ? { branch: { in: allowed } } : {};
    const dropped = req.query.view === 'dropped';
    const rows = await prisma.pendingStudent.findMany({
      where: { status: dropped ? 'DROPPED' : 'WAITING', ...scope, student: { deletedAt: null } },
      include,
      orderBy: [{ createdAt: 'asc' }]
    });
    const from = await prisma.cycle.findMany({ where: { id: { in: rows.map(r => r.fromCycleId).filter(Boolean) } }, select: { id: true, name: true } });
    const fromName = new Map(from.map(c => [c.id, c.name]));
    res.json({
      waiting: rows.map(r => ({ ...view(r, req.user), fromCycle: r.fromCycleId ? { id: r.fromCycleId, name: fromName.get(r.fromCycleId) || 'An earlier course' } : null })),
      tested: await testedPending(req.user, { dropped }),
      canAct: isMod(req.user),
      canSeeMoney: mayHandleMoney(req.user)
    });
  } catch (error) {
    send(res, error, next);
  }
};

// Adds a student to pending: the next level of a finished course, or a waiting list (also straight after a test).
export const addPending = atomic(async (req, res, next) => {
  try {
    const body = req.body || {};
    const student = await prisma.student.findUnique({ where: { id: String(body.studentId || '') } });
    if (!student || student.deletedAt) fail('Student not found.', 404);
    let target, test = null;
    if (body.fromCycleId) target = { kind: 'NEXT_LEVEL', ...(await nextLevelOf(body.fromCycleId, student.id)) };
    else {
      const umbrella = await prisma.course.findUnique({ where: { id: String(body.parentCourseId || '') } });
      if (!umbrella || umbrella.archivedAt) fail('Choose the course.');
      const branch = String(body.branch || '').toUpperCase();
      if (!EMPLOYEE_BRANCHES.includes(branch)) fail('Choose the branch.');
      const level = levelFor(umbrella, body.level === undefined ? null : body.level);
      if (level == null && !allowsNoLevel(umbrella)) fail('Choose the level.');
      target = { kind: 'WAITING', parentCourseId: umbrella.id, branch, level };
    }
    if (body.placementTestId) {
      test = await prisma.placementTest.findUnique({ where: { id: String(body.placementTestId) } });
      if (!test || test.studentId !== student.id || test.score == null) fail('That test has no result yet.');
    }
    // Mods add anyone; the testing office only straight after a test, for the branches they test in.
    if (!isMod(req.user) && !(test && req.user.canPlacementTest)) fail('Only mods can add students to a waiting list.', 403);
    assertBranch(req.user, target.branch);
    if (
      await prisma.pendingStudent.findFirst({
        where: { studentId: student.id, parentCourseId: target.parentCourseId, branch: target.branch, level: target.level, status: 'WAITING' }
      })
    )
      fail(`${student.name} is already waiting for this course.`, 409);
    const plan = readPlan(body, req.user);
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) || null : null;
    const pending = await prisma.pendingStudent.create({
      data: { studentId: student.id, ...target, note, placementTestId: test?.id || null, plan: plan.plan, createdBy: req.user.username },
      include
    });
    if (plan.plan === 'PAID') await recordPayment(pending, student, plan, req.user);
    const umbrella = await prisma.course.findUnique({ where: { id: target.parentCourseId }, select: { name: true } });
    const what = `${umbrella.name}${target.level != null ? ' ' + target.level : ''} (${target.branch})`;
    await logAction(
      target.kind === 'NEXT_LEVEL' ? 'REGISTER_NEXT_LEVEL' : 'ADD_TO_WAITING_LIST',
      `${student.name} is waiting for ${what}${plan.plan === 'PAID' ? `; paid ${Number(plan.amountMinor) / 100} EGP` : plan.plan === 'EXEMPT' ? '; exempt' : '; pays later'}${test ? '; after a placement test' : ''}.`,
      req.user.username
    );
    res.status(201).json({ message: `${student.name} is now waiting for ${what}.`, id: pending.id });
  } catch (error) {
    send(res, error, next);
  }
});

// A "pay later" student pays while still waiting (mods).
export const payPending = atomic(async (req, res, next) => {
  try {
    if (!mayHandleMoney(req.user)) fail('Only mods record payments.', 403);
    const pending = await prisma.pendingStudent.findUnique({ where: { id: req.params.id }, include: { payment: true, student: true } });
    if (!pending || pending.status !== 'WAITING') fail('This student is no longer waiting.', 409);
    assertBranch(req.user, pending.branch);
    if (pending.payment && pending.payment.status !== 'REFUNDED') fail('A payment is already recorded for this student.', 409);
    const amountMinor = moneyMinor(req.body.amount, 'Amount paid');
    if (amountMinor <= 0n) fail('Enter the amount paid.');
    if (pending.payment) await prisma.pendingPayment.update({ where: { id: pending.payment.id }, data: { pendingStudentId: null } });
    await recordPayment(pending, pending.student, { amountMinor, ...paymentFields(req.body) }, req.user);
    await prisma.pendingStudent.update({ where: { id: pending.id }, data: { plan: 'PAID' } });
    await logAction('PENDING_PAYMENT', `${pending.student.name} paid ${Number(amountMinor) / 100} EGP while waiting.`, req.user.username);
    res.json({ message: 'Payment recorded.' });
  } catch (error) {
    send(res, error, next);
  }
});

// Drop: out of pending, kept (with the test and the student) and restorable. Money paid is refunded or kept.
export const dropPending = atomic(async (req, res, next) => {
  try {
    if (!isMod(req.user)) fail('Only mods can drop students.', 403);
    const pending = await prisma.pendingStudent.findUnique({ where: { id: req.params.id }, include: { payment: true, student: true } });
    if (!pending || pending.status !== 'WAITING') fail('This student is no longer waiting.', 409);
    assertBranch(req.user, pending.branch);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) || null : null;
    const paid = pending.payment?.status === 'HELD' ? pending.payment : null;
    if (paid) {
      if (typeof req.body?.refund !== 'boolean') fail(`${pending.student.name} paid ${Number(paid.amountMinor) / 100} EGP. Choose whether it is refunded or kept.`);
      // Like other money: once the main mod checked it, only admins and the main mod give it back.
      if (req.body.refund && !canSeePayroll(req.user) && (await prisma.moneyCheck.findUnique({ where: { kind_recordId: { kind: 'PENDING', recordId: paid.id } } })))
        fail('The main mod has already confirmed this money. Ask the main mod or an admin to refund it.', 403);
      await prisma.pendingPayment.update({
        where: { id: paid.id },
        data: { status: req.body.refund ? 'REFUNDED' : 'KEPT', closedAt: new Date(), closedBy: req.user.username }
      });
    }
    await prisma.pendingStudent.update({
      where: { id: pending.id },
      data: { status: 'DROPPED', droppedAt: new Date(), droppedBy: req.user.username, dropReason: reason }
    });
    await logAction(
      'DROP_PENDING_STUDENT',
      `Dropped ${pending.student.name} from pending${reason ? `: ${reason}` : ''}${paid ? `; ${Number(paid.amountMinor) / 100} EGP ${req.body.refund ? 'refunded' : 'kept'}` : ''}.`,
      req.user.username
    );
    res.json({ message: `${pending.student.name} dropped.` });
  } catch (error) {
    send(res, error, next);
  }
});

export const restorePending = atomic(async (req, res, next) => {
  try {
    if (!isMod(req.user)) fail('Only mods can restore students.', 403);
    const pending = await prisma.pendingStudent.findUnique({ where: { id: req.params.id }, include: { payment: true, student: true } });
    if (!pending || pending.status !== 'DROPPED') fail('This student is not dropped.', 409);
    assertBranch(req.user, pending.branch);
    // Kept money goes back to waiting with them; refunded money stays refunded (they pay again later).
    if (pending.payment?.status === 'KEPT')
      await prisma.pendingPayment.update({ where: { id: pending.payment.id }, data: { status: 'HELD', closedAt: null, closedBy: null } });
    await prisma.pendingStudent.update({
      where: { id: pending.id },
      data: { status: 'WAITING', droppedAt: null, droppedBy: null, dropReason: null, ...(pending.payment?.status === 'REFUNDED' ? { plan: 'LATER' } : {}) }
    });
    await logAction('RESTORE_PENDING_STUDENT', `Restored ${pending.student.name} to pending.`, req.user.username);
    res.json({ message: `${pending.student.name} is back in pending.` });
  } catch (error) {
    send(res, error, next);
  }
});

// Deletes a waiting entry for good (added by mistake): gone from pending and from Dropped, as if it never happened.
// The student stays. Money taken for it is deleted with it; once the main mod checked that money, only admins and
// the main mod can delete it.
export const deletePending = atomic(async (req, res, next) => {
  try {
    if (!isMod(req.user)) fail('Only mods can delete students from pending.', 403);
    const pending = await prisma.pendingStudent.findUnique({ where: { id: req.params.id }, include: { payment: true, student: true, parentCourse: true } });
    if (!pending || pending.status === 'PLACED') fail('This student is no longer pending.', 409);
    assertBranch(req.user, pending.branch);
    if (req.body?.confirm !== true) fail('Confirm the permanent deletion.');
    const paid = pending.payment && pending.payment.status !== 'REFUNDED' ? pending.payment : null;
    if (pending.payment) {
      const check = await prisma.moneyCheck.findUnique({ where: { kind_recordId: { kind: 'PENDING', recordId: pending.payment.id } } });
      if (check && !canSeePayroll(req.user)) fail('The main mod has already confirmed this money. Ask the main mod or an admin to delete it.', 403);
      if (check) await prisma.moneyCheck.delete({ where: { id: check.id } });
      await prisma.pendingPayment.delete({ where: { id: pending.payment.id } });
    }
    await prisma.pendingStudent.delete({ where: { id: pending.id } });
    await logAction(
      'DELETE_PENDING_STUDENT',
      `Permanently deleted ${pending.student.name}'s waiting entry for ${pending.parentCourse.name}${pending.level != null ? ' ' + pending.level : ''} (${pending.branch})${paid ? `; its ${Number(paid.amountMinor) / 100} EGP payment was deleted too` : ''}. The student record stays.`,
      req.user.username
    );
    res.json({ message: `${pending.student.name}'s waiting entry was deleted.` });
  } catch (error) {
    send(res, error, next);
  }
});

// Tested students: dropped from "Pending after a test" (the test itself stays), and restored.
export const dropTest = atomic(async (req, res, next) => {
  try {
    if (!isMod(req.user)) fail('Only mods can drop students.', 403);
    const test = await prisma.placementTest.findUnique({ where: { id: req.params.id }, include: { student: true } });
    if (!test) fail('Test not found.', 404);
    assertBranch(req.user, test.branch);
    const restore = req.path.endsWith('/restore');
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) || null : null;
    await prisma.placementTest.update({
      where: { id: test.id },
      data: restore ? { droppedAt: null, droppedBy: null, dropReason: null } : { droppedAt: new Date(), droppedBy: req.user.username, dropReason: reason }
    });
    await logAction(restore ? 'RESTORE_TESTED_STUDENT' : 'DROP_TESTED_STUDENT', `${restore ? 'Restored' : 'Dropped'} ${test.student.name} (tested, not placed)${reason ? `: ${reason}` : ''}.`, req.user.username);
    res.json({ message: `${test.student.name} ${restore ? 'is back in pending' : 'dropped'}.` });
  } catch (error) {
    send(res, error, next);
  }
});

// Places chosen students into an existing course.
export const placePending = atomic(async (req, res, next) => {
  try {
    if (!isMod(req.user)) fail('Only mods can place students.', 403);
    const { cycle, placed } = await placeMany(req.body?.cycleId, req.body?.items, req.user);
    await logAction(
      'PLACE_PENDING_STUDENTS',
      `Placed ${placed.length} pending student${placed.length === 1 ? '' : 's'} in ${cycle.name}: ${placed.map(p => p.student.name).join(', ')}.`,
      req.user.username
    );
    res.json({ message: `${placed.length} student${placed.length === 1 ? '' : 's'} placed in ${cycle.name}.` });
  } catch (error) {
    send(res, error, next);
  }
});
