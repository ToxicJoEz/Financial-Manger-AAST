import prisma from '../db/prisma.js';

// Everything waiting for the main mod about one course (a new cycle from a branch mod, and employee requests: add,
// replace, remove, close hours) is ONE notification per manager: a "course review". New requests on the same course
// join it and bring it back to unread; once everything is decided or withdrawn it is resolved.
export const REVIEW = 'COURSE_REVIEW';
// The answer to whoever asked: one per person per review, listing what was accepted, changed or rejected.
export const RESULT = 'REVIEW_RESULT';
// "A new course started": to the branch's mods and users, and the course's instructors with an account.
export const STARTED = 'COURSE_STARTED';

const bold = (text, colour = 'emerald') => `<span class="font-bold text-${colour}-600">${text}</span>`;
const clean = text => String(text ?? '').replace(/[<>&]/g, '');
const day = date =>
  date
    ? new Date(date).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'UTC' })
    : 'not set';

export const managers = () =>
  prisma.user.findMany({
    where: { OR: [{ role: 'admin' }, { role: 'mod', branchScope: null }], isActive: true, isBanned: false },
    select: { id: true, username: true }
  });

// What one request asks for, in a few words: "Add Ahmed", "Replace Sara with Ahmed", "Close Sara's hours at 12 h".
export function requestLabel(request, names = {}) {
  const who = clean(names.instructor ?? request.instructor?.name ?? 'an employee');
  const old = clean(names.replaced ?? request.replacedInstructor?.name ?? 'an employee');
  if (request.type === 'REMOVE') return `Remove ${who}`;
  if (request.type === 'REPLACE') return `Replace ${old} with ${who}`;
  if (request.type === 'CLOSE_HOURS') return `Close ${who}'s hours at ${request.hours} h`;
  return `Add ${who}`;
}

// The course and everything still waiting on it.
export async function pendingFor(cycleId) {
  const cycle = await prisma.cycle.findUnique({
    where: { id: cycleId },
    select: { id: true, name: true, branch: true, approvalStatus: true, archivedAt: true, createdById: true }
  });
  if (!cycle) return null;
  const requests = await prisma.pendingAssignment.findMany({
    where: { courseId: cycleId, status: 'PENDING' },
    include: { instructor: { select: { name: true } }, submittedBy: { select: { id: true, username: true } } },
    orderBy: { createdAt: 'asc' }
  });
  const replaced = requests.filter(r => r.replacedInstructorId).map(r => r.replacedInstructorId);
  const names = new Map(
    (replaced.length ? await prisma.instructor.findMany({ where: { id: { in: replaced } }, select: { id: true, name: true } }) : []).map(
      i => [i.id, i.name]
    )
  );
  const creator =
    cycle.createdById &&
    (await prisma.user.findUnique({ where: { id: cycle.createdById }, select: { id: true, username: true } }));
  return {
    cycle,
    // An archived cycle has nothing to decide: it was withdrawn (or rejected) already.
    newCycle: cycle.approvalStatus === 'PENDING' && !cycle.archivedAt,
    creator,
    requests: cycle.archivedAt
      ? []
      : requests.map(r => ({ ...r, replacedInstructor: r.replacedInstructorId ? { name: names.get(r.replacedInstructorId) } : null }))
  };
}

// Brings each manager's review notification for this course up to date. bump: something new arrived, so it shows as
// unread and moves to the top. With nothing left to decide, the review is marked resolved.
export async function refreshReview(cycleId, { bump = true, resolvedBy = null } = {}) {
  const state = await pendingFor(cycleId);
  const open = { type: REVIEW, relatedId: cycleId, isResolved: false };
  const waiting = state && (state.newCycle || state.requests.length);
  if (!waiting) {
    await prisma.notification.updateMany({
      where: open,
      data: { isResolved: true, isRead: true, ...(resolvedBy ? { resolvedBy } : {}) }
    });
    return;
  }
  const people = [
    ...new Set([...(state.newCycle && state.creator ? [state.creator.username] : []), ...state.requests.map(r => r.submittedBy.username)])
  ];
  const items = [...(state.newCycle ? ['New course'] : []), ...state.requests.map(r => requestLabel(r))];
  const title = state.cycle.name;
  const message = `${people.map(p => bold('@' + clean(p), 'blue')).join(', ')} ${people.length === 1 ? 'is' : 'are'} waiting on ${bold(clean(state.cycle.name))} (${clean(state.cycle.branch)}): ${items.join(' · ')}.`;
  for (const manager of await managers()) {
    if (people.length === 1 && people[0] === manager.username) continue;
    const existing = await prisma.notification.findFirst({ where: { ...open, userId: manager.id }, select: { id: true } });
    if (existing)
      await prisma.notification.update({
        where: { id: existing.id },
        data: { title, message, ...(bump ? { isRead: false, createdAt: new Date() } : {}) }
      });
    else await prisma.notification.create({ data: { userId: manager.id, title, message, type: REVIEW, relatedId: cycleId } });
  }
}

// One answer per person: what happened to each thing they asked for, with the changes the reviewer made in a few words.
export async function sendResults(cycle, lines, reviewer, reason) {
  const byPerson = new Map();
  for (const line of lines) {
    if (!line.to || line.to === reviewer.id) continue;
    if (!byPerson.has(line.to)) byPerson.set(line.to, []);
    byPerson.get(line.to).push(line.text);
  }
  for (const [userId, texts] of byPerson)
    await prisma.notification.create({
      data: {
        userId,
        title: `Your requests on ${cycle.name}`,
        message: `${bold('@' + clean(reviewer.username), 'blue')} reviewed ${bold(clean(cycle.name))}: ${texts.join(' · ')}.${reason ? ` Note: ${clean(reason)}` : ''}`,
        type: RESULT,
        relatedId: cycle.id,
        isResolved: true,
        resolvedBy: reviewer.username
      }
    });
}

// Tells the branch's mods and users, and the course's instructors with an account, that a course started. Never the
// person who created it, admins or the main mod (they created or approved it).
export async function announceCourse(cycleId, { except = [] } = {}) {
  const cycle = await prisma.cycle.findUnique({
    where: { id: cycleId },
    include: {
      parentCourse: { select: { isPrivate: true } },
      instructors: { select: { instructorId: true, instructor: { select: { name: true } } } }
    }
  });
  if (!cycle || cycle.archivedAt || cycle.approvalStatus !== 'APPROVED') return;
  const branchPeople = (
    await prisma.user.findMany({
      where: {
        isBanned: false,
        isActive: true,
        OR: [{ role: 'mod', branchScope: cycle.branch }, { role: 'user', branches: { contains: cycle.branch } }]
      },
      select: { id: true, role: true, branches: true }
    })
  ).filter(u => u.role === 'mod' || String(u.branches || '').split(',').includes(cycle.branch));
  const teachers = cycle.instructors.length
    ? await prisma.user.findMany({
        where: { role: 'instructor', isBanned: false, instructorId: { in: cycle.instructors.map(i => i.instructorId) } },
        select: { id: true }
      })
    : [];
  const skip = new Set(except.filter(Boolean));
  const creator = cycle.createdById ? await prisma.user.findUnique({ where: { id: cycle.createdById }, select: { username: true } }) : null;
  const facts = [
    cycle.parentCourse?.isPrivate ? 'Private' : 'Group',
    ...(cycle.isOnline ? ['Online'] : []),
    cycle.branch,
    `${day(cycle.startDate)} → ${day(cycle.endDate)}`,
    cycle.instructors.length ? `Teaching: ${cycle.instructors.map(i => clean(i.instructor.name)).join(', ')}` : 'No employee yet',
    ...(creator ? [`created by @${clean(creator.username)}`] : [])
  ];
  const data = [];
  for (const u of branchPeople)
    if (!skip.has(u.id))
      data.push({
        userId: u.id,
        title: `New course: ${cycle.name}`,
        message: `${bold(clean(cycle.name))} started. ${facts.join(' · ')}.`,
        type: STARTED,
        relatedId: cycle.id,
        isResolved: true
      });
  // Instructors get a short note on their phone.
  for (const u of teachers)
    if (!skip.has(u.id))
      data.push({
        userId: u.id,
        title: `New course: ${cycle.name}`,
        message: `You teach ${clean(cycle.name)}, from ${day(cycle.startDate)}.`,
        type: STARTED,
        relatedId: cycle.id,
        isResolved: true
      });
  if (data.length) await prisma.notification.createMany({ data });
}
