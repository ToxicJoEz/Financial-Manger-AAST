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
  ok(await req('/auth/register', 'POST', { username: 'fouad-money', password: 'FouadTest!1234', role: 'mod', branchScope: 'FOUAD' }, main));
  const fouad = await login('fouad-money', 'FouadTest!1234');
  const month = cairoToday().slice(0, 7),
    year = month.slice(0, 4);
  const income = async (auth = main) => ok(await req('/finances/income?month=' + month, 'GET', undefined, auth));
  const checks = async () => ok(await req('/finances/checks?branch=FOUAD', 'GET', undefined, main));
  const testChecks = async () => (await checks()).items.filter(i => i.kind === 'TEST');
  const before = (await income()).summary;

  // A branch mod's test money counts in income at once and waits in Checks.
  const first = ok(
    await req('/placements', 'POST', { studentId: 'demo-student-1', branch: 'FOUAD', price: 300.5, paymentMethod: 'CASH', receiptNumber: 'R-9' }, fouad)
  );
  assert.equal(first.price, 300.5);
  let report = await income();
  assert.equal(report.summary.tests - before.tests, 300.5);
  assert.equal(Math.round((report.summary.income - before.income) * 100) / 100, 300.5);
  const fouadRow = report.branches.find(b => b.branch === 'FOUAD');
  assert.equal(fouadRow.tests, 300.5);
  assert(report.tests.some(t => t.amount === 300.5 && t.branch === 'FOUAD'));
  const yearReport = ok(await req('/finances/income?year=' + year, 'GET', undefined, main));
  assert.equal(yearReport.months.find(m => m.month === month).summary.tests, report.summary.tests);
  assert.equal(ok(await req('/finances/overview?year=' + year, 'GET', undefined, main)).income.tests, yearReport.summary.tests);
  let waiting = await testChecks();
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].amount, 300.5);
  assert.equal(waiting[0].receiptNumber, 'R-9');
  assert.equal(waiting[0].state, 'UNCHECKED');

  // Money the main mod records needs no check; a free test has no money.
  ok(await req('/placements', 'POST', { studentId: 'demo-student-2', branch: 'FOUAD', price: 100 }, main));
  const free = ok(await req('/placements', 'POST', { studentId: 'demo-student-3', branch: 'FOUAD', price: 0 }, fouad));
  assert.equal(free.price, 0);
  assert.equal((await testChecks()).length, 1);
  assert.equal((await income()).summary.tests - before.tests, 400.5);
  // Prices must make sense.
  for (const price of [-5, 'abc', ''])
    assert.equal((await req('/placements', 'POST', { studentId: 'demo-student-4', branch: 'FOUAD', price }, fouad)).status, 400);

  // Like tuition: a branch mod cannot change recorded money, but may add a missing price.
  assert.equal((await req('/placements/' + first.id, 'PUT', { price: 1 }, fouad)).status, 403);
  assert.equal((await req('/placements/' + first.id, 'PUT', { price: 0 }, fouad)).status, 403);
  ok(await req('/placements/' + first.id, 'PUT', { isOnline: true }, fouad));
  assert.equal(ok(await req('/placements/' + free.id, 'PUT', { price: 50 }, fouad)).price, 50);
  assert.equal((await testChecks()).length, 2);

  // Checking it, then a change by the main mod shows as changed after the check.
  const item = { kind: 'TEST', id: waiting[0].id };
  assert.equal((await req('/finances/checks', 'POST', { branch: 'FOUAD', items: [item] }, fouad)).status, 403);
  ok(await req('/finances/checks', 'POST', { branch: 'FOUAD', items: [item] }, main));
  const stateOf = async id => (await testChecks()).find(i => i.id === id)?.state;
  assert.equal(await stateOf(item.id), 'CHECKED');
  assert.equal(ok(await req('/placements/' + first.id, 'PUT', { price: 250, paymentMethod: 'CASH', receiptNumber: 'R-9' }, main)).price, 250);
  assert.equal(await stateOf(item.id), 'CHANGED');
  ok(await req('/finances/checks/uncheck', 'POST', { branch: 'FOUAD', items: [item] }, main));
  assert.equal(await stateOf(item.id), 'UNCHECKED');

  // Branch mods see their own branch's money only; the testing office sees no money.
  ok(await req('/placements', 'POST', { studentId: 'demo-student-4', branch: 'MIAMI', price: 70 }, main));
  assert((await income(fouad)).tests.every(t => t.branch === 'FOUAD'));
  const joe = await prisma.user.findUnique({ where: { username: 'Joe' } });
  ok(await req(`/users/${joe.id}/permissions`, 'PUT', { canPlacementTest: true }, main));
  const tester = await login('Joe');
  const office = ok(await req('/placements?status=all', 'GET', undefined, tester)).rows;
  assert(office.length && office.every(t => !('price' in t) && !('payment' in t)));
  assert.equal((await req('/placements/' + first.id, 'PUT', { price: 5, score: 30, level: 'KET', purpose: 'IELTS' }, tester)).status, 403);
  const scored = ok(await req('/placements/' + first.id, 'PUT', { score: 30, level: 'KET', purpose: 'IELTS' }, tester));
  assert(!('price' in scored));
  assert.equal(ok(await req('/students/demo-student-1', 'GET', undefined, main)).placementTests.find(t => t.id === first.id).price, 250);

  // The money follows the test to another branch, and leaves income when the test is deleted.
  ok(await req('/placements/' + first.id, 'PUT', { branch: 'MIAMI' }, main));
  assert(!(await testChecks()).some(i => i.id === item.id));
  const total = (await income()).summary.tests;
  ok(await req('/placements/' + first.id, 'DELETE', {}, main));
  assert.equal((await income()).summary.tests, total - 250);

  // The export carries it for managers.
  const exported = ok(
    await req('/exports', 'POST', { sheets: { placements: ['student', 'branch', 'paid'] }, filters: { branch: 'FOUAD' } }, main)
  );
  assert(exported.sheets[0].rows.some(r => r.paid === 50) && exported.sheets[0].rows.every(r => r.branch === 'FOUAD'));

  // Deleting the student for good keeps the money in income.
  const temp = ok(
    await req('/placements', 'POST', { newStudent: { name: 'Leaving Student', mobile: '01055500055' }, branch: 'MIAMI', price: 40 }, main)
  );
  const kept = (await income()).summary.tests;
  ok(await req(`/students/${temp.studentId}/permanent`, 'DELETE', { confirm: true }, main));
  assert.equal((await income()).summary.tests, kept);

  const logs = JSON.stringify(await prisma.systemLog.findMany({ where: { action: { in: ['ADD_PLACEMENT_TEST', 'UPDATE_PLACEMENT_TEST', 'DELETE_PLACEMENT_TEST'] } } }));
  for (const text of ['300.5 EGP', 'Price 300.5 → 250 EGP', '250 EGP was removed from income']) assert(logs.includes(text), text);
  console.log('PASS: placement test money is in income and checks, locked for branch mods, hidden from the testing office');
} finally {
  await new Promise(resolve => server.close(resolve));
  await prisma.$disconnect();
}
