import assert from 'node:assert/strict';
import express from 'express';
import service from '../../src/vercel.js';
import prisma from '../../src/db/prisma.js';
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
  ok(await req('/auth/register', 'POST', { username: 'fouad-online', password: 'FouadTest!1234', role: 'mod', branchScope: 'FOUAD' }, main));
  const fouad = await login('fouad-online', 'FouadTest!1234');

  // Online is a tag on a cycle inside its branch; an online cycle has no room.
  const make = body => ({ parentCourseId: 'course-ket', cycleNumber: 1, branch: 'FOUAD', startDate: '2026-11-03', courseFee: 900, ...body });
  const normal = ok(await req('/cycles', 'POST', make({ venue: 'Room 1' }), main));
  assert.equal(normal.isOnline, false, 'normal unless marked');
  const online = ok(await req('/cycles', 'POST', make({ cycleNumber: 2, isOnline: true, venue: 'Room 2' }), fouad));
  assert.equal(online.isOnline, true);
  assert.equal(online.venue, null);
  assert.equal(online.branch, 'FOUAD');
  assert.equal((await req('/cycles', 'POST', make({ cycleNumber: 3, isOnline: 'yes' }), main)).status, 400);
  // Branch mods see their whole branch, online or not; the filter splits them.
  const ids = async (query, auth) => ok(await req('/cycles?parentCourseId=course-ket&pageSize=100' + query, 'GET', undefined, auth)).rows.map(r => r.id);
  const all = await ids('', fouad);
  assert(all.includes(normal.id) && all.includes(online.id));
  const onlyOnline = await ids('&online=yes', main);
  assert(onlyOnline.includes(online.id) && !onlyOnline.includes(normal.id));
  const notOnline = await ids('&online=no', main);
  assert(!notOnline.includes(online.id) && notOnline.includes(normal.id));
  assert.equal((await req('/cycles?online=maybe', 'GET', undefined, main)).status, 400);

  // Marking a cycle online clears its room, and it can be switched back.
  let edited = ok(await req('/cycles/' + normal.id, 'PUT', { isOnline: true }, main));
  assert.equal(edited.isOnline, true);
  assert.equal(edited.venue, null);
  edited = ok(await req('/cycles/' + normal.id, 'PUT', { venue: 'Room 5' }, main));
  assert.equal(edited.venue, null, 'online cycles keep no room');
  edited = ok(await req('/cycles/' + normal.id, 'PUT', { isOnline: false, venue: 'Room 5' }, main));
  assert.equal(edited.isOnline, false);
  assert.equal(edited.venue, 'Room 5');
  // An unrelated edit leaves the tag alone.
  assert.equal(ok(await req('/cycles/' + online.id, 'PUT', { details: 'x' }, main)).isOnline, true);
  const logs = await prisma.systemLog.findMany({ where: { action: 'UPDATE_CYCLE' } });
  assert(JSON.stringify(logs).includes('marked online'), 'logged');
  // A normal level can be followed by an online one in the same branch.
  const next = ok(await req('/cycles', 'POST', make({ cycleNumber: 4, startDate: '2027-01-05', previousCycleId: normal.id, isOnline: true }), main));
  assert.equal(next.previousCycleId, normal.id);

  // Income counts online cycles inside their branch.
  const income = ok(await req('/finances/income?month=2026-11', 'GET', undefined, main));
  const row = income.cycles.find(c => c.id === online.id);
  assert(row?.isOnline && row.branch === 'FOUAD');

  // Placement tests.
  const test = ok(await req('/placements', 'POST', { studentId: 'demo-student-1', branch: 'FOUAD', isOnline: true }, fouad));
  assert.equal(test.isOnline, true);
  // Whoever creates tests may change it, even before there is a result.
  assert.equal(ok(await req('/placements/' + test.id, 'PUT', { isOnline: false }, fouad)).isOnline, false);
  assert.equal(ok(await req('/placements/' + test.id, 'PUT', { isOnline: true }, main)).isOnline, true);
  const scored = ok(await req('/placements/' + test.id, 'PUT', { score: 30, level: 'KET', purpose: 'IELTS' }, main));
  assert.equal(scored.isOnline, true, 'entering the result leaves the tag alone');
  assert.equal(ok(await req('/students/demo-student-1', 'GET', undefined, main)).placementTests.find(t => t.id === test.id).isOnline, true);

  // Online is not a branch: not in the list, and nothing can be created in it.
  assert(!ok(await req('/branches', 'GET', undefined, main)).some(b => b.active && /online/i.test(b.code)));
  assert((await req('/cycles', 'POST', make({ branch: 'ONLINE' }), main)).status >= 400);
  assert.equal((await req('/finances/checks?branch=ONLINE', 'GET', undefined, main)).status, 400);
  // An Online branch from an older copy: deleting it keeps anything in it as "Online - old", and it cannot come back.
  if (!(await prisma.branch.findUnique({ where: { code: 'ONLINE' } })))
    await prisma.branch.create({ data: { code: 'ONLINE', name: 'Online', color: '#05875f' } });
  const stray = await prisma.placementTest.create({ data: { studentId: 'demo-student-2', branch: 'ONLINE', enteredBy: 'x' } });
  ok(await req('/branches/ONLINE', 'DELETE', { mode: 'KEEP', confirm: true }, main));
  assert.equal((await prisma.placementTest.findUnique({ where: { id: stray.id } })).branch, 'ONLINE-OLD');
  const kept = ok(await req('/branches', 'GET', undefined, main)).find(b => b.code === 'ONLINE-OLD');
  assert(kept && !kept.active && / - old$/.test(kept.name), JSON.stringify(kept));
  assert((await req('/branches', 'POST', { name: 'Online' }, main)).status >= 400);
  // A course kept under the old branch can be given its real branch, and that branch's mod then sees it.
  const old = ok(await req('/cycles', 'POST', make({ cycleNumber: 7 }), main));
  const after = ok(await req('/cycles', 'POST', make({ cycleNumber: 8, startDate: '2027-02-05', previousCycleId: old.id, studentIds: [] }), main));
  ok(
    await req(
      `/cycles/${old.id}/enrollments`,
      'POST',
      { studentId: 'demo-student-5', tuitionType: 'FULL', recordPayment: true, amountPaid: 900, paymentMethod: 'CASH' },
      main
    )
  );
  const entry = await prisma.paymentEntry.findFirst({ where: { courseId: old.id } });
  await prisma.moneyCheck.create({ data: { kind: 'PAYMENT', recordId: entry.id, branch: 'ONLINE-OLD', fingerprint: 'x', checkedBy: 'x' } });
  await prisma.cycle.updateMany({
    where: { id: { in: [old.id, after.id] } },
    data: { branch: 'ONLINE-OLD', archivedAt: new Date(), archivedBy: 'online-branch-retired' }
  });
  // Admins only: the main mod and branch mods read it at most.
  const admin = await login('main-admin');
  assert.match(ok(await req('/cycles/' + old.id, 'GET', undefined, main)).lockedReason, /Only an admin/);
  assert.equal(ok(await req('/cycles/' + old.id, 'GET', undefined, admin)).lockedReason, null);
  assert((await ids('&status=archived&branch=ONLINE-OLD', main)).includes(old.id), 'in the archive');
  assert(!(await ids('', main)).includes(old.id));
  // A tab's number matches its list, whatever the branch filter.
  for (const branch of ['ONLINE-OLD', 'FOUAD']) {
    const page = ok(await req(`/cycles?status=archived&branch=${branch}`, 'GET', undefined, main));
    assert.equal(page.counts.archived, page.total, branch);
  }
  for (const [path, method, body] of [
    ['/cycles/' + old.id, 'PUT', { branch: 'FOUAD' }],
    [`/cycles/${old.id}/restore`, 'POST', {}],
    [`/cycles/${old.id}/permanent`, 'DELETE', { confirm: true }],
    [`/cycles/${old.id}/enrollments`, 'POST', { studentId: 'demo-student-4', tuitionType: 'EXEMPT' }],
    ['/cycles/bulk-archive', 'POST', { ids: [old.id] }]
  ])
    assert.equal((await req(path, method, body, main)).status, 403, path);
  assert((await req('/cycles/' + old.id, 'PUT', { branch: 'FOUAD' }, fouad)).status >= 403);
  assert.equal((await req('/cycles/' + old.id, 'GET', undefined, fouad)).status, 404);
  const moved = ok(await req('/cycles/' + old.id, 'PUT', { branch: 'FOUAD' }, admin));
  assert(moved.branch === 'FOUAD' && moved.isOnline && moved.archivedAt === null);
  // Its linked level and its checked money come along, and the branch's mod now sees both.
  const back = await ids('', fouad);
  assert(back.includes(old.id) && back.includes(after.id));
  assert.equal((await prisma.moneyCheck.findFirst({ where: { recordId: entry.id } })).branch, 'FOUAD');
  // From here it is a normal course of its branch again.
  ok(await req('/cycles/' + old.id, 'PUT', { details: 'ok' }, main));
  console.log('PASS: online is a tag on cycles and placement tests inside their branch; the old branch is kept as history');
} finally {
  await new Promise(resolve => server.close(resolve));
  await prisma.$disconnect();
}
