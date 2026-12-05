import assert from 'node:assert/strict';
import express from 'express';
import service from '../../src/vercel.js';
import prisma from '../../src/db/prisma.js';
import { cairoToday } from '../../src/utils/academyDate.js';
const app = express();
app.use(service);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api`;
async function req(path, method = 'GET', body, auth) {
  const response = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer ' + auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}
const ok = r => {
  assert(r.status < 300, JSON.stringify(r.data));
  return r.data;
};
const login = async (username, password = 'IsolatedDemoTest!123') =>
  ok(await req('/auth/login', 'POST', { username, password })).token;
try {
  const main = await login('Youssef Wael');
  ok(await req('/auth/register', 'POST', { username: 'fouad-pending', password: 'FouadTest!1234', role: 'mod', branchScope: 'FOUAD' }, main));
  const fouad = await login('fouad-pending', 'FouadTest!1234');
  const joeUser = await prisma.user.findUnique({ where: { username: 'Joe' } });
  ok(await req(`/users/${joeUser.id}/permissions`, 'PUT', { canPlacementTest: true }, main));
  const joe = await login('Joe');
  const month = cairoToday().slice(0, 7);
  const nextMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 7);
  const income = async (m = month) => ok(await req('/finances/income?month=' + m, 'GET', undefined, main)).summary;
  const checks = async () => ok(await req('/finances/checks?branch=FOUAD&status=', 'GET', undefined, main)).items;
  const list = async (auth = main, view = '') => ok(await req('/pending' + (view ? '?view=' + view : ''), 'GET', undefined, auth));
  const before = await income();
  const beforeNext = await income(nextMonth);

  // ---- Step 1: who is pending
  // A waiting list for KET 2 in Fouad: two students paid, one pays later.
  const wait = (studentId, extra) => req('/pending', 'POST', { studentId, parentCourseId: 'course-ket', branch: 'FOUAD', level: 2, note: 'Evenings', ...extra }, fouad);
  const a = ok(await wait('demo-student-1', { plan: 'PAID', amount: 800, paymentMethod: 'CASH', receiptNumber: 'W-1' })).id;
  const b = ok(await wait('demo-student-2', { plan: 'PAID', amount: 1000 })).id;
  const c = ok(await wait('demo-student-3', { plan: 'LATER' })).id;
  assert.equal((await wait('demo-student-1', {})).status, 409, 'once per course');
  assert.equal((await req('/pending', 'POST', { studentId: 'demo-student-4', parentCourseId: 'course-ket', branch: 'MIAMI', level: 2 }, fouad)).status, 403, 'own branch only');
  assert.equal((await req('/pending', 'POST', { studentId: 'demo-student-4', parentCourseId: 'course-ket', branch: 'FOUAD', level: 2 }, joe)).status, 403, 'users only view');
  let pending = await list();
  assert.equal(pending.waiting.filter(w => w.parentCourseId === 'course-ket' && w.level === 2).length, 3);
  assert.equal(pending.waiting.find(w => w.id === a).payment.amount, 800);
  const forJoe = await list(joe);
  assert(forJoe.waiting.length && forJoe.waiting.every(w => !w.payment), 'users never see money');

  // Registering for the next level of a finished course.
  const ket1 = ok(await req('/cycles', 'POST', { parentCourseId: 'course-ket', cycleNumber: 1, branch: 'FOUAD', startDate: '2026-09-01', courseFee: 900 }, main));
  ok(await req(`/cycles/${ket1.id}/enrollments`, 'POST', { studentId: 'demo-student-5', tuitionType: 'EXEMPT' }, main));
  assert.equal((await req('/pending', 'POST', { studentId: 'demo-student-5', fromCycleId: ket1.id }, fouad)).status, 409, 'only after it finished');
  await prisma.cycle.update({ where: { id: ket1.id }, data: { isFinished: true } });
  const d = ok(await req('/pending', 'POST', { studentId: 'demo-student-5', fromCycleId: ket1.id, plan: 'EXEMPT' }, fouad)).id;
  const next = (await list()).waiting.find(w => w.id === d);
  assert(next.kind === 'NEXT_LEVEL' && next.level === 2 && next.branch === 'FOUAD' && next.fromCycle.id === ket1.id);

  // Tested students: the testing office puts one on a waiting list right after the result (never with money).
  const test = ok(await req('/placements', 'POST', { studentId: 'demo-student-6', branch: 'FOUAD', price: 0 }, main));
  ok(await req('/placements/' + test.id, 'PUT', { score: 40, level: 'PET', purpose: 'IELTS' }, joe));
  assert((await list()).tested.some(t => t.id === test.id), 'pending after a test');
  ok(await req('/pending', 'POST', { studentId: 'demo-student-6', placementTestId: test.id, parentCourseId: 'course-pet', branch: 'FOUAD', level: 1, plan: 'PAID', amount: 999 }, joe));
  pending = await list();
  assert(!pending.tested.some(t => t.id === test.id), 'moved to the waiting list');
  const fromTest = pending.waiting.find(w => w.placementTestId === test.id);
  assert(fromTest.plan === 'LATER' && !fromTest.payment, 'users cannot enter money');
  // Drop and restore a tested student; the test stays.
  const test2 = ok(await req('/placements', 'POST', { studentId: 'demo-student-7', branch: 'FOUAD', price: 0 }, main));
  ok(await req('/placements/' + test2.id, 'PUT', { score: 30, level: 'KET', purpose: 'IELTS' }, main));
  ok(await req(`/pending/tests/${test2.id}/drop`, 'POST', { reason: 'Moved away' }, fouad));
  assert(!(await list()).tested.some(t => t.id === test2.id));
  assert((await list(main, 'dropped')).tested.some(t => t.id === test2.id));
  assert(ok(await req('/placements?status=dropped', 'GET', undefined, main)).rows.some(t => t.id === test2.id), 'Tests → Dropped');
  ok(await req(`/pending/tests/${test2.id}/restore`, 'POST', {}, fouad));
  assert((await list()).tested.some(t => t.id === test2.id));

  // ---- Step 2: money paid while waiting is outside the totals, in Checks, and counted once when the course starts
  let now = await income();
  assert.equal(now.waitingHeld - (before.waitingHeld || 0), 1800);
  assert.equal(now.income, before.income, 'held money is not in the totals');
  const heldA = (await checks()).find(i => i.kind === 'PENDING' && i.amount === 800);
  assert(heldA && heldA.state === 'UNCHECKED' && heldA.receiptNumber === 'W-1');
  ok(await req('/finances/checks', 'POST', { branch: 'FOUAD', items: [{ kind: 'PENDING', id: heldA.id }] }, main));
  // The normal enroll window refuses a student who paid while waiting (the money must move with them).
  const open = ok(await req('/cycles', 'POST', { parentCourseId: 'course-ket', cycleNumber: 2, branch: 'FOUAD', startDate: '2026-01-05', courseFee: 1000 }, main));
  assert.equal((await req(`/cycles/${open.id}/enrollments`, 'POST', { studentId: 'demo-student-1', tuitionType: 'FULL', recordPayment: true, amountPaid: 1000 }, main)).status, 409);

  // A new KET 2 linked to KET 1: every payment that differs from the fee needs a choice.
  const make = items => ({ parentCourseId: 'course-ket', cycleNumber: 2, branch: 'FOUAD', startDate: nextMonth + '-03', courseFee: 1000, previousCycleId: ket1.id, pendingItems: items });
  assert.equal((await req('/cycles', 'POST', make([{ pendingId: a }]), main)).status, 400, 'paid 800 of 1000: choose');
  const ket2 = ok(await req('/cycles', 'POST', make([
    { pendingId: a, tuitionType: 'DISCOUNTED' },
    { pendingId: b },
    { pendingId: c, tuitionType: 'FULL' },
    { pendingId: d },
    { testId: test2.id }
  ]), main));
  assert.equal(ket2.previousCycleId, ket1.id);
  const enrolled = await prisma.enrollment.findMany({ where: { courseId: ket2.id }, include: { student: true } });
  const of = id => enrolled.find(e => e.studentId === id);
  assert.equal(enrolled.length, 5);
  assert(of('demo-student-1').customFee === 800 && of('demo-student-1').amountPaid === 800, 'discounted to what they paid');
  assert(of('demo-student-2').customFee === null && of('demo-student-2').amountPaid === 1000, 'paid in full');
  assert(of('demo-student-3').amountPaid === 0 && of('demo-student-3').customFee === null, 'pay later: still owes the fee');
  assert(of('demo-student-5').customFee === 0, 'exempt');
  assert.equal(of('demo-student-7').amountPaid, 0, 'tested student joins unpaid');
  pending = await list();
  assert(![a, b, c, d].some(id => pending.waiting.some(w => w.id === id)), 'they left pending');
  assert(!pending.tested.some(t => t.id === test2.id));
  // Counted once: gone from "waiting", in the course's start month, and the check carried over.
  now = await income();
  assert.equal(now.waitingHeld, before.waitingHeld || 0);
  assert.equal(now.income, before.income);
  const later = await income(nextMonth);
  assert.equal(Math.round((later.income - beforeNext.income) * 100) / 100, 1800, 'once, in the course start month');
  const all = await checks();
  assert(!all.some(i => i.kind === 'PENDING' && i.id === heldA.id), 'no longer a waiting payment');
  const moved = all.filter(i => i.kind === 'PAYMENT' && i.cycleId === ket2.id);
  assert.equal(moved.length, 2);
  assert.equal(moved.find(i => i.amount === 800).state, 'CHECKED', 'the check came along');
  assert.equal(moved.find(i => i.amount === 1000).state, 'UNCHECKED');

  // Dropping someone who paid: kept counts in the month paid; restored, it is held again; refunded counts nowhere.
  const e = ok(await wait('demo-student-8', { plan: 'PAID', amount: 500 })).id;
  assert.equal((await req(`/pending/${e}/drop`, 'POST', {}, fouad)).status, 400, 'refund or keep must be chosen');
  ok(await req(`/pending/${e}/drop`, 'POST', { refund: false, reason: 'Changed mind' }, fouad));
  assert.equal(Math.round(((await income()).income - before.income) * 100) / 100, 500);
  assert((await list(main, 'dropped')).waiting.some(w => w.id === e));
  ok(await req(`/pending/${e}/restore`, 'POST', {}, fouad));
  assert.equal((await income()).income, before.income);
  ok(await req(`/pending/${e}/drop`, 'POST', { refund: true }, main));
  now = await income();
  assert(now.income === before.income && now.waitingHeld === (before.waitingHeld || 0), 'refunded: nowhere');
  assert.equal((await checks()).find(i => i.kind === 'PENDING' && i.type === 'PENDING_REFUNDED').amount, 0);

  // Pay later, then pay while waiting.
  const f = ok(await wait('demo-student-4', {})).id;
  assert.equal((await req(`/pending/${f}/pay`, 'POST', { amount: 300 }, joe)).status, 403);
  ok(await req(`/pending/${f}/pay`, 'POST', { amount: 300, paymentMethod: 'CARD' }, fouad));
  assert.equal(Math.round(((await income()).waitingHeld - (before.waitingHeld || 0)) * 100) / 100, 300);

  // Deleted by mistake: gone for good with its money, the student stays; branch mods cannot delete checked money.
  const g = ok(await wait('demo-student-2', { plan: 'PAID', amount: 200 })).id;
  assert.equal((await req('/pending/' + g, 'DELETE', {}, fouad)).status, 400, 'must confirm');
  const gPay = (await checks()).find(i => i.kind === 'PENDING' && i.amount === 200);
  ok(await req('/finances/checks', 'POST', { branch: 'FOUAD', items: [{ kind: 'PENDING', id: gPay.id }] }, main));
  assert.equal((await req('/pending/' + g, 'DELETE', { confirm: true }, fouad)).status, 403);
  const heldBefore = (await income()).waitingHeld;
  ok(await req('/pending/' + g, 'DELETE', { confirm: true }, main));
  assert.equal(await prisma.pendingStudent.count({ where: { id: g } }), 0);
  assert(!(await checks()).some(i => i.id === gPay.id));
  assert.equal(Math.round((heldBefore - (await income()).waitingHeld) * 100) / 100, 200);
  assert(await prisma.student.findUnique({ where: { id: 'demo-student-2' } }), 'the student stays');

  const logs = JSON.stringify(await prisma.systemLog.findMany());
  for (const text of ['paid 800 EGP', 'KET 2 (FOUAD)', '500 EGP kept', '5 pending students placed']) assert(logs.includes(text), text);
  console.log('PASS: pending students wait, are dropped or placed; money while waiting is counted once, when the course starts');
} finally {
  await new Promise(resolve => server.close(resolve));
  await prisma.$disconnect();
}
