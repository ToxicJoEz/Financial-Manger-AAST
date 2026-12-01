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
  // A running cycle with students and an employee on it.
  const link = await prisma.courseInstructor.findFirst({
    where: { course: { isFinished: false, archivedAt: null, enrollments: { some: { deletedAt: null } } } },
    select: { instructorId: true, courseId: true }
  });
  assert(link, 'needs a running cycle with an employee and students');
  const employeeId = link.instructorId, cycleId = link.courseId;

  // Accounts: only admins and the main mod create them, from the employee; usernames are unique ignoring case.
  const branchMod = ok(await req('/auth/register', 'POST', { username: 'att-fouad-mod', password: 'FouadAtt!1234', role: 'mod', branchScope: 'FOUAD' }, main));
  const fouad = await login('att-fouad-mod', 'FouadAtt!1234');
  assert.equal((await req(`/employees/${employeeId}/account`, 'POST', { username: 'teacher1', password: 'Teacher!123' }, fouad)).status, 403);
  assert.equal((await req(`/employees/${employeeId}/account`, 'POST', { username: 'teacher1', password: 'short' }, main)).status, 400);
  assert.equal((await req(`/employees/${employeeId}/account`, 'POST', { username: 'youssef wael', password: 'Teacher!123' }, main)).status, 400);
  const created = ok(await req(`/employees/${employeeId}/account`, 'POST', { username: 'teacher1', password: 'Teacher!123' }, main));
  assert.equal(created.account.username, 'teacher1');
  assert.equal((await req(`/employees/${employeeId}/account`, 'POST', { username: 'teacher2', password: 'Teacher!123' }, main)).status, 409);
  assert.equal(ok(await req(`/employees/${employeeId}/account`, 'GET', undefined, main)).account.username, 'teacher1');
  // Instructor accounts are not listed with the team.
  assert(!ok(await req('/users', 'GET', undefined, main)).some?.(u => u.username === 'teacher1'));

  // The instructor signs in and can use My courses only.
  const teacher = await login('TEACHER1', 'Teacher!123');
  const me = ok(await req('/auth/me', 'GET', undefined, teacher)).user;
  assert.equal(me.role, 'instructor');
  for (const path of ['/students', '/cycles', '/employees', '/finances', '/placements', '/users', `/cycles/${cycleId}/attendance`])
    assert.equal((await req(path, 'GET', undefined, teacher)).status, 403, path);
  const mine = ok(await req('/my/courses', 'GET', undefined, teacher));
  assert(mine.active.some(c => c.id === cycleId));
  assert([...mine.active, ...mine.completed].every(c => !('courseFee' in c)));
  const course = ok(await req(`/my/courses/${cycleId}`, 'GET', undefined, teacher));
  assert(course.students.length > 0 && course.students.every(s => s.name && 'mobile' in s && !('amountPaid' in s)));
  const [first, second] = course.students;
  // Managers' own routes stay closed to other staff accounts too.
  assert.equal((await req('/my/courses', 'GET', undefined, main)).status, 403);

  // Today's attendance: mark, change within 2 hours, add a note; it is today's record.
  const marked = ok(await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: first.id, present: true }, teacher));
  assert.equal(marked.present, true);
  assert.equal(marked.day, course.today);
  const changed = ok(await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: first.id, present: false, note: 'Arrived late, left early' }, teacher));
  assert.equal(changed.present, false);
  assert.equal(changed.note, 'Arrived late, left early');
  assert.equal(await prisma.attendance.count({ where: { courseId: cycleId, studentId: first.id } }), 1);
  // Still editable an hour and a half later (the window is 2 hours, not 15 minutes).
  await prisma.attendance.update({ where: { id: changed.id }, data: { createdAt: new Date(Date.now() - 90 * 60 * 1000) } });
  assert.equal(ok(await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: first.id, note: 'Arrived late, left early' }, teacher)).present, false);
  // After 2 hours the instructor cannot change it, not even the note.
  await prisma.attendance.update({ where: { id: changed.id }, data: { createdAt: new Date(Date.now() - (2 * 60 + 1) * 60 * 1000) } });
  assert.equal((await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: first.id, present: true }, teacher)).status, 409);
  assert.equal((await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: first.id, note: 'changed' }, teacher)).status, 409);
  // A student outside the course is refused; a first mark needs present or absent.
  const outsider = await prisma.student.findFirst({ where: { enrollments: { none: { courseId: cycleId } } }, select: { id: true } });
  if (outsider) assert.equal((await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: outsider.id, present: true }, teacher)).status, 400);
  if (second) assert.equal((await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: second.id, note: 'x' }, teacher)).status, 400);
  // Instructors never see who marked; their view says whether a mark is their own.
  const myView = ok(await req(`/my/courses/${cycleId}`, 'GET', undefined, teacher)).records;
  assert(myView.every(r => !('markedBy' in r) && !('instructorId' in r) && r.mine === true));
  // Removing a mark (tapping it again) within the 2 hours clears it and its window, so it can be marked later.
  if (second) {
    ok(await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: second.id, present: true }, teacher));
    assert.equal(ok(await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: second.id, present: null }, teacher)).cleared, true);
    assert.equal(await prisma.attendance.count({ where: { courseId: cycleId, studentId: second.id } }), 0);
    const again = ok(await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: second.id, present: false }, teacher));
    assert(new Date(again.editableUntil) > new Date(Date.now() + 119 * 60 * 1000));
    // A locked mark cannot be removed by the instructor.
    assert.equal((await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: first.id, present: null }, teacher)).status, 409);
    // Only the instructor who made a mark can change it: a co-instructor on the same cycle cannot.
    const other = await prisma.instructor.findFirst({ where: { archivedAt: null, id: { not: employeeId }, courseAssignments: { none: { courseId: cycleId } } }, select: { id: true } });
    ok(await req(`/cycles/${cycleId}/instructors`, 'POST', { instructorId: other.id, hourlyRate: 150 }, main));
    ok(await req(`/employees/${other.id}/account`, 'POST', { username: 'teacher-two', password: 'TeacherTwo!123' }, main));
    const teacher2 = await login('teacher-two', 'TeacherTwo!123');
    const refused = await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: second.id, present: true }, teacher2);
    assert.equal(refused.status, 403);
    assert(!refused.data.error.includes('teacher1'));
    assert.equal(ok(await req(`/my/courses/${cycleId}`, 'GET', undefined, teacher2)).records.find(r => r.studentId === second.id).mine, false);
    // Instructors set their own password (with their current one).
    assert.equal((await req('/users/profile', 'PUT', { currentPassword: 'wrong', newPassword: 'TeacherTwo!456' }, teacher2)).status, 400);
    ok(await req('/users/profile', 'PUT', { currentPassword: 'TeacherTwo!123', newPassword: 'TeacherTwo!456' }, teacher2));
    await login('teacher-two', 'TeacherTwo!456');
  }

  // Admins and the main mod: any day, no time limit, can clear; not in the future; branch mods cannot.
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  const tomorrow = new Date(Date.now() + 24 * 3600 * 1000).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  ok(await req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: first.id, day: course.today, present: true }, main));
  ok(await req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: first.id, day: yesterday, present: false, note: 'Entered by the main mod' }, main));
  assert.equal((await req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: first.id, day: tomorrow, present: true }, main)).status, 400);
  // Everyone who can see a cycle sees its attendance, read-only and without who marked; branch mods see their own
  // branch only (another branch's cycle does not exist for them).
  const cycleBranch = (await prisma.cycle.findUnique({ where: { id: cycleId }, select: { branch: true } })).branch;
  const branchView = await req(`/cycles/${cycleId}/attendance`, 'GET', undefined, fouad);
  if (cycleBranch === 'FOUAD') {
    assert.equal(ok(branchView).canEdit, false);
    assert(branchView.data.records.every(r => !('markedBy' in r)));
    assert.equal((await req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: first.id, day: yesterday, present: true }, fouad)).status, 403);
  } else assert.equal(branchView.status, 404);
  let sheet = ok(await req(`/cycles/${cycleId}/attendance`, 'GET', undefined, main));
  assert.equal(sheet.canEdit, true);
  assert.deepEqual(sheet.days, [yesterday, course.today].sort());
  assert.equal(sheet.records.find(r => r.day === course.today && r.studentId === first.id).present, true);
  ok(await req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: first.id, day: yesterday, present: null }, main));
  sheet = ok(await req(`/cycles/${cycleId}/attendance`, 'GET', undefined, main));
  assert.deepEqual(sheet.days, [course.today]);

  // The student's details show their attendance in this cycle.
  const studentInfo = ok(await req(`/students/${first.id}`, 'GET', undefined, main));
  assert(studentInfo.enrollments.find(e => e.courseId === cycleId).attendance.present >= 1);
  // Team & access lists instructor accounts apart, for admins and the main mod; their role cannot be changed.
  const instructorAccounts = ok(await req('/users/instructors', 'GET', undefined, main));
  const listed = instructorAccounts.find(a => a.username === 'teacher1');
  assert(listed && listed.instructor.id === employeeId && 'isLocked' in listed);
  assert.equal((await req('/users/instructors', 'GET', undefined, fouad)).status, 403);
  assert.equal((await req(`/users/${listed.id}/role`, 'PUT', { role: 'mod' }, main)).status, 400);
  ok(await req(`/users/${listed.id}/status`, 'PUT', { isBanned: true }, main));
  assert.equal((await req('/auth/login', 'POST', { username: 'teacher1', password: 'Teacher!123' })).status, 403);
  ok(await req(`/users/${listed.id}/status`, 'PUT', { isBanned: false }, main));
  // The activity log searches everything, including a person's full name and the details of each entry.
  const found = ok(await req('/logs?search=' + encodeURIComponent('take attendance'), 'GET', undefined, main));
  assert(found.total > 0 && found.items.every(i => /attendance/i.test(i.action + ' ' + i.description)));

  // Several first marks for one student at the same moment (a double tap, or a retry) all succeed: one mark, the last
  // change wins, no false "could not be saved".
  const third = second;
  assert(third, 'needs a second student');
  ok(await req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: third.id, day: course.today, present: null }, main));
  {
    const together = await Promise.all([true, false, true].map(present => req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: third.id, present }, teacher)));
    assert(together.every(r => r.status === 200), JSON.stringify(together.map(r => [r.status, r.data])));
    assert.equal(await prisma.attendance.count({ where: { courseId: cycleId, studentId: third.id, day: course.today } }), 1);
    const both = await Promise.all([req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: third.id, day: yesterday, present: true }, main), req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: third.id, day: yesterday, present: false }, main)]);
    assert(both.every(r => r.status === 200));
    assert.equal(await prisma.attendance.count({ where: { courseId: cycleId, studentId: third.id, day: yesterday } }), 1);
    ok(await req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: third.id, day: yesterday, present: null }, main));
  }

  // The employee's attendance sheets list their cycles with the marks.
  const sheets = ok(await req(`/employees/${employeeId}/attendance`, 'GET', undefined, main)).sheets;
  const own = sheets.find(s => s.cycle.id === cycleId);
  assert(own && own.records.length >= 1 && own.students.length > 0);

  // Closing one assignment makes it read-only and limits attendance to its Cairo teaching dates.
  const assignmentKey = { courseId_instructorId: { courseId: cycleId, instructorId: employeeId } };
  const closedAt = new Date(yesterday + 'T12:00:00Z');
  await prisma.courseInstructor.update({ where: assignmentKey, data: { createdAt: closedAt, closedAt } });
  ok(await req(`/cycles/${cycleId}/attendance`, 'PUT', { studentId: first.id, day: yesterday, present: false }, main));
  const closedList = ok(await req('/my/courses', 'GET', undefined, teacher));
  assert(!closedList.active.some(c => c.id === cycleId));
  assert.equal(closedList.completed.find(c => c.id === cycleId)?.closedAt, closedAt.toISOString());
  const closedView = ok(await req(`/my/courses/${cycleId}`, 'GET', undefined, teacher));
  assert.deepEqual(closedView.records.map(r => r.day), [yesterday]);
  for (const change of [{ present: true }, { present: null }, { note: 'Edit' }]) {
    assert.equal((await req(`/my/courses/${cycleId}/attendance`, 'PUT', { studentId: first.id, ...change }, teacher)).status, 403);
  }
  await prisma.cycle.update({ where: { id: cycleId }, data: { isFinished: true } });
  await prisma.cycle.update({ where: { id: cycleId }, data: { isFinished: false } });
  assert(ok(await req('/my/courses', 'GET', undefined, teacher)).completed.some(c => c.id === cycleId));
  await prisma.courseInstructor.update({ where: assignmentKey, data: { closedAt: null } });
  assert(ok(await req('/my/courses', 'GET', undefined, teacher)).active.some(c => c.id === cycleId));
  await prisma.cycle.update({ where: { id: cycleId }, data: { approvalStatus: 'PENDING' } });
  ok(await req(`/my/courses/${cycleId}`, 'GET', undefined, teacher));
  await prisma.courseInstructor.delete({ where: assignmentKey });
  assert.equal((await req(`/my/courses/${cycleId}`, 'GET', undefined, teacher)).status, 404);

  // Password reset and removing the account.
  ok(await req(`/employees/${employeeId}/account/password`, 'PUT', { password: 'NewTeacher!123' }, main));
  assert.equal((await req('/auth/login', 'POST', { username: 'teacher1', password: 'Teacher!123' })).status, 401);
  await login('teacher1', 'NewTeacher!123');
  ok(await req(`/employees/${employeeId}/account`, 'DELETE', undefined, main));
  assert.equal((await req('/my/courses', 'GET', undefined, teacher)).status, 401);
  assert(branchMod.user.id);
  console.log('PASS: instructors take today’s attendance on their own courses; managers see and correct any day');
} finally {
  await new Promise(resolve => server.close(resolve));
  await prisma.$disconnect();
}
