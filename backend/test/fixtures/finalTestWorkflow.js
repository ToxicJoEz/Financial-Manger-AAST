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
const login = async (username, password = 'IsolatedDemoTest!123') => ok(await req('/auth/login', 'POST', { username, password })).token;
try {
  const main = await login('Youssef Wael');
  const link = await prisma.courseInstructor.findFirst({
    where: { course: { isFinished: false, archivedAt: null, enrollments: { some: { deletedAt: null } } } },
    select: { instructorId: true, courseId: true }
  });
  const employeeId = link.instructorId, cycleId = link.courseId;
  ok(await req(`/employees/${employeeId}/account`, 'POST', { username: 'test-teacher', password: 'TestTeacher!123' }, main));
  const teacher = await login('test-teacher', 'TestTeacher!123');

  // The tab is always open (no dates); the instructor sets the maximum first.
  let mine = ok(await req(`/my/courses/${cycleId}/test`, 'GET', undefined, teacher));
  assert.equal(mine.canEdit, true);
  assert.equal(mine.test.maxScore, null);
  assert(mine.students.length >= 1);
  const [a, b, ...rest] = mine.students;
  assert.equal((await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: a.id, score: 10 }] }, teacher)).status, 400);
  ok(await req(`/my/courses/${cycleId}/test`, 'PUT', { maxScore: 50 }, teacher));
  assert.equal((await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: a.id, score: 60 }] }, teacher)).status, 400);
  assert.equal((await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: a.id, score: -1 }] }, teacher)).status, 400);
  mine = ok(await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: a.id, score: 45.555, note: 'Strong writing' }] }, teacher));
  assert.equal(mine.scores.find(s => s.studentId === a.id).score, 45.56);
  assert(!('enteredBy' in mine.scores[0]));
  // The maximum cannot drop below a score already given.
  assert.equal((await req(`/my/courses/${cycleId}/test`, 'PUT', { maxScore: 40 }, teacher)).status, 400);
  // Clearing a score with no note removes the result; absent clears the score.
  if (b) {
    ok(await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: b.id, score: 30 }] }, teacher));
    ok(await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: b.id, score: null }] }, teacher));
    assert.equal(await prisma.finalTestScore.count({ where: { courseId: cycleId, studentId: b.id } }), 0);
    // Submitting needs every student to have a score or be absent.
    assert.equal((await req(`/my/courses/${cycleId}/test/submit`, 'POST', {}, teacher)).status, 400);
    mine = ok(await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: b.id, score: 20, absent: true }] }, teacher));
    const absent = mine.scores.find(s => s.studentId === b.id);
    assert.equal(absent.absent, true);
    assert.equal(absent.score, null);
  }
  for (const s of rest) ok(await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: s.id, score: 25 }] }, teacher));

  // Everyone who can see the cycle sees the results; only admins and the main mod change them.
  const fouadMod = ok(await req('/auth/register', 'POST', { username: 'test-fouad-mod', password: 'FouadTest!1234', role: 'mod', branchScope: 'FOUAD' }, main));
  const fouad = await login('test-fouad-mod', 'FouadTest!1234');
  const branch = (await prisma.cycle.findUnique({ where: { id: cycleId }, select: { branch: true } })).branch;
  const seen = await req(`/cycles/${cycleId}/test`, 'GET', undefined, fouad);
  if (branch === 'FOUAD') assert.equal(ok(seen).canEdit, false);
  else assert.equal(seen.status, 404);
  assert([403, 404].includes((await req(`/cycles/${cycleId}/test`, 'PUT', { maxScore: 60 }, fouad)).status));
  assert.equal((await req(`/cycles/${cycleId}/test`, 'GET', undefined, teacher)).status, 403);

  // Submitting locks the results for the instructor.
  mine = ok(await req(`/my/courses/${cycleId}/test/submit`, 'POST', {}, teacher));
  assert(mine.test.submittedAt && mine.canEdit === false);
  assert.equal((await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: a.id, score: 40 }] }, teacher)).status, 409);
  assert.equal((await req(`/my/courses/${cycleId}/test/submit`, 'POST', {}, teacher)).status, 409);
  // Admins and the main mod change them at any time and can unlock them for the instructor.
  let managed = ok(await req(`/cycles/${cycleId}/test`, 'GET', undefined, main));
  assert.equal(managed.canEdit, true);
  assert.equal(managed.test.submittedBy, 'test-teacher');
  managed = ok(await req(`/cycles/${cycleId}/test`, 'PUT', { scores: [{ studentId: a.id, score: 48 }] }, main));
  assert.equal(managed.scores.find(s => s.studentId === a.id).score, 48);
  ok(await req(`/cycles/${cycleId}/test/reopen`, 'POST', {}, main));
  assert.equal(ok(await req(`/my/courses/${cycleId}/test`, 'GET', undefined, teacher)).canEdit, true);
  ok(await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: a.id, score: 49 }] }, teacher));

  // The student's details show the result.
  const student = ok(await req(`/students/${a.id}`, 'GET', undefined, main));
  assert.deepEqual(student.enrollments.find(e => e.courseId === cycleId).finalTest, { score: 49, absent: false, maxScore: 50 });

  // An instructor whose part ended (hours closed) sees it read-only; one not on the course cannot open it.
  const key = { courseId_instructorId: { courseId: cycleId, instructorId: employeeId } };
  await prisma.courseInstructor.update({ where: key, data: { closedAt: new Date() } });
  assert.equal(ok(await req(`/my/courses/${cycleId}/test`, 'GET', undefined, teacher)).canEdit, false);
  assert.equal((await req(`/my/courses/${cycleId}/test`, 'PUT', { scores: [{ studentId: a.id, score: 30 }] }, teacher)).status, 403);
  await prisma.courseInstructor.update({ where: key, data: { closedAt: null } });
  const other = await prisma.instructor.findFirst({ where: { archivedAt: null, courseAssignments: { none: { courseId: cycleId } } }, select: { id: true } });
  ok(await req(`/employees/${other.id}/account`, 'POST', { username: 'other-teacher', password: 'OtherTeacher!123' }, main));
  assert.equal((await req(`/my/courses/${cycleId}/test`, 'GET', undefined, await login('other-teacher', 'OtherTeacher!123'))).status, 404);

  // Everything is in the activity log.
  const actions = (await prisma.systemLog.findMany({ where: { action: { in: ['ENTER_TEST_SCORES', 'SUBMIT_TEST_RESULTS', 'EDIT_TEST_RESULTS', 'REOPEN_TEST_RESULTS'] } }, select: { action: true } })).map(r => r.action);
  for (const action of ['ENTER_TEST_SCORES', 'SUBMIT_TEST_RESULTS', 'EDIT_TEST_RESULTS', 'REOPEN_TEST_RESULTS']) assert(actions.includes(action), action + ' is logged');
  assert(fouadMod.user.id);
  console.log('PASS: final tests: instructors set the maximum and scores, submit to lock; managers edit and unlock; all logged');
} finally {
  await new Promise(resolve => server.close(resolve));
  await prisma.$disconnect();
}
