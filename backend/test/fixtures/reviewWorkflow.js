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
  const main = await login('Youssef Wael'),
    admin = await login('main-admin'),
    joe = await login('Joe');
  ok(await req('/auth/register', 'POST', { username: 'fouad-review', password: 'FouadTest!1234', role: 'mod', branchScope: 'FOUAD' }, main));
  const fouad = await login('fouad-review', 'FouadTest!1234');
  ok(await req('/employees/demo-instructor-1/account', 'POST', { username: 'teach-review', password: 'TeachReview!123' }, main));
  const teacher = await login('teach-review', 'TeachReview!123');
  const ids = Object.fromEntries(
    (await prisma.user.findMany({ where: { username: { in: ['Youssef Wael', 'main-admin', 'Joe', 'fouad-review', 'teach-review'] } } })).map(u => [u.username, u.id])
  );
  const notes = (who, cycleId, type) =>
    prisma.notification.findMany({ where: { userId: ids[who], relatedId: cycleId, ...(type ? { type } : {}) } });
  const make = body => ({ parentCourseId: 'course-ket', branch: 'FOUAD', courseFee: 1000, totalHours: 20, ...body });

  // 1. A branch mod's new course and their employee request are ONE notification for the main mod.
  const cycle = ok(await req('/cycles', 'POST', make({ cycleNumber: 1, startDate: '2026-12-10' }), fouad));
  assert.equal(cycle.approvalStatus, 'PENDING');
  let review = await notes('Youssef Wael', cycle.id, 'COURSE_REVIEW');
  assert.equal(review.length, 1);
  await prisma.notification.update({ where: { id: review[0].id }, data: { isRead: true } });
  const asked = ok(await req(`/cycles/${cycle.id}/instructors`, 'POST', { instructorId: 'demo-instructor-2' }, fouad)).pending;
  review = await notes('Youssef Wael', cycle.id, 'COURSE_REVIEW');
  assert.equal(review.length, 1, 'joined the same notification');
  assert(!review[0].isRead && /New course/.test(review[0].message) && /Add /.test(review[0].message), review[0].message);
  assert.equal((await notes('main-admin', cycle.id, 'COURSE_REVIEW')).length, 1);
  assert.equal(await prisma.notification.count({ where: { relatedId: asked.id } }), 0, 'no separate request notification');
  // Whoever asked may change it while it waits; nobody else can.
  assert.equal((await req('/assignments/' + asked.id, 'PUT', { instructorId: 'demo-instructor-3' }, main)).status, 403);
  ok(await req('/assignments/' + asked.id, 'PUT', { instructorId: 'demo-instructor-3' }, fouad));
  assert.equal((await prisma.pendingAssignment.findUnique({ where: { id: asked.id } })).instructorId, 'demo-instructor-3');

  // 2. The main mod reviews it all: accepts the course (after changing its fee) and the employee, with another one.
  assert.equal((await req('/reviews/' + cycle.id, 'GET', undefined, fouad)).status, 403);
  const open = ok(await req('/reviews/' + cycle.id, 'GET', undefined, main));
  assert(open.newCycle && open.requests.length === 1 && open.requests[0].type === 'ASSIGN');
  ok(await req('/cycles/' + cycle.id, 'PUT', { courseFee: 1200 }, main));
  const decided = ok(
    await req(
      '/reviews/' + cycle.id,
      'POST',
      {
        course: { decision: 'approve', edited: ['fee'] },
        requests: { [asked.id]: { decision: 'approve', instructorId: 'demo-instructor-1', hourlyRate: 150 } }
      },
      main
    )
  );
  assert.equal(decided.waiting, 0);
  assert.equal((await prisma.cycle.findUnique({ where: { id: cycle.id } })).approvalStatus, 'APPROVED');
  const team = await prisma.courseInstructor.findMany({ where: { courseId: cycle.id } });
  assert(team.length === 1 && team[0].instructorId === 'demo-instructor-1' && team[0].hourlyRate === 150);
  assert((await notes('Youssef Wael', cycle.id, 'COURSE_REVIEW'))[0].isResolved, 'review closed');
  // One answer to the branch mod, with the changes in a few words.
  const answer = await notes('fouad-review', cycle.id, 'REVIEW_RESULT');
  assert.equal(answer.length, 1);
  assert(/approved \(changed: fee\)/.test(answer[0].message) && /instead of/.test(answer[0].message), answer[0].message);
  // "New course": the branch's users and the instructor with an account; never its creator, the main mod or admins.
  assert.equal((await notes('Joe', cycle.id, 'COURSE_STARTED')).length, 1);
  assert.equal((await notes('teach-review', cycle.id, 'COURSE_STARTED')).length, 1);
  for (const who of ['fouad-review', 'Youssef Wael', 'main-admin']) assert.equal((await notes(who, cycle.id, 'COURSE_STARTED')).length, 0, who);
  const mine = ok(await req('/notifications/history', 'GET', undefined, teacher)).items;
  assert(mine.some(n => n.type === 'COURSE_STARTED' && n.relatedId === cycle.id), 'instructors read their own');
  assert.equal((await req('/notifications/history?action=NEW_COURSE', 'GET', undefined, joe)).data.items.length >= 1, true);

  // 3. Some accepted, some left for later; withdrawing the last one closes the review.
  const add = ok(await req(`/cycles/${cycle.id}/instructors`, 'POST', { instructorId: 'demo-instructor-2' }, fouad)).pending;
  const remove = ok(await req(`/cycles/${cycle.id}/instructors/${team[0].id}`, 'DELETE', undefined, fouad)).pending;
  assert.equal((await notes('Youssef Wael', cycle.id, 'COURSE_REVIEW')).filter(n => !n.isResolved).length, 1, 'a new review');
  const partly = ok(
    await req('/reviews/' + cycle.id, 'POST', { requests: { [add.id]: { decision: 'approve', hourlyRate: 100 }, [remove.id]: { decision: 'later' } } }, main)
  );
  assert.equal(partly.waiting, 1);
  ok(await req('/assignments/' + remove.id, 'DELETE', undefined, fouad));
  assert.equal((await notes('Youssef Wael', cycle.id, 'COURSE_REVIEW')).filter(n => !n.isResolved).length, 0);

  // 4. Rejecting a new course rejects everything on it, with one answer.
  const second = ok(await req('/cycles', 'POST', make({ cycleNumber: 2, startDate: '2026-12-12' }), fouad));
  const onSecond = ok(await req(`/cycles/${second.id}/instructors`, 'POST', { instructorId: 'demo-instructor-2' }, fouad)).pending;
  ok(await req('/reviews/' + second.id, 'POST', { course: { decision: 'reject' }, reason: 'Wrong month' }, main));
  const gone = await prisma.cycle.findUnique({ where: { id: second.id } });
  assert(gone.approvalStatus === 'REJECTED' && gone.archivedAt);
  assert.equal((await prisma.pendingAssignment.findUnique({ where: { id: onSecond.id } })).status, 'REJECTED');
  const rejected = await notes('fouad-review', second.id, 'REVIEW_RESULT');
  assert(rejected.length === 1 && /rejected/.test(rejected[0].message) && /Wrong month/.test(rejected[0].message));
  assert.equal((await notes('Joe', second.id, 'COURSE_STARTED')).length, 0, 'never announced');

  // 5. A course the main mod creates runs at once: the branch hears now, the main mod does not.
  const direct = ok(await req('/cycles', 'POST', make({ cycleNumber: 3, startDate: '2026-12-15' }), main));
  assert.equal((await notes('Joe', direct.id, 'COURSE_STARTED')).length, 1);
  assert.equal((await notes('fouad-review', direct.id, 'COURSE_STARTED')).length, 1);
  assert.equal((await notes('Youssef Wael', direct.id)).length, 0);

  // 6. The list filters by the new kinds, and the review is logged.
  const pendingReviews = ok(await req('/notifications/history?action=REVIEW&status=RESOLVED', 'GET', undefined, admin)).items;
  assert(pendingReviews.some(n => n.relatedId === cycle.id && n.status === 'RESOLVED' && n.request?.course?.name === cycle.name));
  assert(await prisma.systemLog.findFirst({ where: { action: 'REVIEW_COURSE' } }));
  console.log('PASS: one review per course, edit and decide each item, one answer per requester, new courses announced to their branch');
} finally {
  await new Promise(resolve => server.close(resolve));
  await prisma.$disconnect();
}
