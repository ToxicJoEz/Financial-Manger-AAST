import { rememberTeaching } from '../utils/teachingRates.js';
import { numberValue } from '../utils/numbers.js';
import prisma, { atomic } from '../db/prisma.js';
import { logAction } from '../utils/logger.js';
import { closeEmployeeHours, closePlan } from '../utils/closeHours.js';
import { refreshReview, requestLabel, sendResults } from '../utils/courseReview.js';
import { canSeePayroll } from '../utils/access.js';

// Employee requests (add, replace, remove, close hours) from branch mods and users. Admins and the main mod decide
// them, usually together in the course review (reviewController.js); these are the per-request actions.
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
const withNames = {
  course: true,
  instructor: true,
  submittedBy: { select: { id: true, username: true, firstName: true, lastName: true } }
};

// The employee a request names, checked: exists, not archived, not on the course already.
async function freeEmployee(courseId, instructorId) {
  const employee = await prisma.instructor.findUnique({ where: { id: String(instructorId || '') } });
  if (!employee || employee.archivedAt) fail('Choose an active employee.', 404);
  if (await prisma.courseInstructor.findFirst({ where: { courseId, instructorId: employee.id } }))
    fail(`${employee.name} is already on this course.`);
  return employee;
}

// Approves one pending request, with the reviewer's changes (another employee, the rate, the hours to close).
// Returns what changed, in a few words, for the answer to whoever asked.
export async function approveRequest(pending, { hourlyRate, instructorId, hours } = {}, user) {
  const changes = [];
  if (pending.course.archivedAt || pending.course.isFinished)
    fail('Reopen the unarchived course before approving changes to its teaching team.', 409);
  const claimed = await prisma.pendingAssignment.updateMany({
    where: { id: pending.id, status: 'PENDING' },
    data: { status: 'APPROVED', resolvedById: user.id }
  });
  if (!claimed.count) fail('Someone already decided this request. Refresh and try again.', 409);

  if (pending.type === 'CLOSE_HOURS') {
    const assignment = await prisma.courseInstructor.findFirst({
      where: { courseId: pending.courseId, instructorId: pending.instructorId || '' }
    });
    if (!assignment) fail('This employee is no longer on the course. Reject this request.', 409);
    const asked = Number(pending.hours);
    const value = hours === undefined || hours === '' || hours === null ? asked : hours;
    const result = await closeEmployeeHours(pending.courseId, assignment.id, value, user.username);
    if (result.hours !== asked) {
      changes.push(`at ${result.hours} h instead of ${asked} h`);
      await prisma.pendingAssignment.update({ where: { id: pending.id }, data: { hours: result.hours } });
    }
    return { changes, log: `Approved closing ${pending.instructor?.name || 'employee'}'s hours at ${result.hours} h in ${pending.course.name}; unpaid earnings recorded.` };
  }

  if (pending.type === 'REMOVE') {
    if (
      await prisma.courseInstructor.findFirst({
        where: { courseId: pending.courseId, instructorId: pending.instructorId, closedAt: { not: null } }
      })
    )
      fail("This employee's hours are closed. Reject this request.", 409);
    await prisma.courseInstructor.deleteMany({ where: { courseId: pending.courseId, instructorId: pending.instructorId } });
    return { changes, log: `Approved removal of ${pending.instructor?.name || 'employee'} from ${pending.course.name}` };
  }

  // Add or replace: needs a rate; the reviewer may pick another employee.
  if (hourlyRate === undefined || hourlyRate === '' || isNaN(numberValue(hourlyRate)) || numberValue(hourlyRate) < 0)
    fail('Enter the hourly rate to approve this employee.');
  let employee = pending.instructorId ? await prisma.instructor.findUnique({ where: { id: pending.instructorId } }) : null;
  if (instructorId && instructorId !== pending.instructorId) {
    employee = await freeEmployee(pending.courseId, instructorId);
    changes.push(`with ${employee.name} instead of ${pending.instructor?.name || 'the requested employee'}`);
    await prisma.pendingAssignment.update({ where: { id: pending.id }, data: { instructorId: employee.id } });
  } else if (!employee || employee.archivedAt) fail('This employee is archived. Restore them or choose another one.', 409);
  if (pending.type === 'REPLACE') {
    const old = await prisma.courseInstructor.findFirst({
      where: { id: pending.replacedAssignmentId || '', courseId: pending.courseId, instructorId: pending.replacedInstructorId || '' }
    });
    if (!old) fail('The original employee has changed since. Reject this request.', 409);
    await prisma.courseInstructor.delete({ where: { id: old.id } });
  }
  if (await prisma.courseInstructor.findFirst({ where: { courseId: pending.courseId, instructorId: employee.id } }))
    fail(`${employee.name} is already on this course.`);
  const rate = numberValue(hourlyRate);
  await prisma.courseInstructor.create({ data: { courseId: pending.courseId, instructorId: employee.id, hourlyRate: rate } });
  await rememberTeaching({ cycleId: pending.courseId, instructorId: employee.id, hourlyRate: rate });
  return {
    changes,
    log: `Approved ${pending.type === 'REPLACE' ? 'replacement with' : 'assignment of'} ${employee.name} in ${pending.course.name} at ${rate} EGP/hr`
  };
}

export async function rejectRequest(pending, user) {
  const claimed = await prisma.pendingAssignment.updateMany({
    where: { id: pending.id, status: 'PENDING' },
    data: { status: 'REJECTED', resolvedById: user.id }
  });
  if (!claimed.count) fail('Someone already decided this request. Refresh and try again.', 409);
  return { log: `Rejected request: ${requestLabel(pending)} in ${pending.course.name}` };
}

const send = (res, error) => res.status(error.status || 500).json({ error: error.message });

export const approveAssignment = atomic(async (req, res) => {
  try {
    const pending = await prisma.pendingAssignment.findUnique({ where: { id: req.params.id }, include: withNames });
    if (!pending) fail('Pending assignment not found', 404);
    if (pending.status !== 'PENDING') fail('Assignment has already been processed');
    const { changes, log } = await approveRequest(pending, req.body || {}, req.user);
    await sendResults(
      pending.course,
      [{ to: pending.submittedById, text: `${requestLabel(pending)}: approved${changes.length ? ' ' + changes.join(', ') : ''}` }],
      req.user
    );
    await refreshReview(pending.courseId, { bump: false, resolvedBy: req.user.username });
    await logAction('ASSIGNMENT_APPROVED', log, req.user.username, pending.submittedBy.username);
    res.json({ message: pending.type === 'REMOVE' ? 'Employee removal approved successfully' : 'Request approved.' });
  } catch (error) {
    send(res, error);
  }
});

export const rejectAssignment = atomic(async (req, res) => {
  try {
    const pending = await prisma.pendingAssignment.findUnique({ where: { id: req.params.id }, include: withNames });
    if (!pending) fail('Pending assignment not found', 404);
    if (pending.status !== 'PENDING') fail('Assignment is already processed');
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    const { log } = await rejectRequest(pending, req.user);
    await sendResults(pending.course, [{ to: pending.submittedById, text: `${requestLabel(pending)}: rejected` }], req.user, reason);
    await refreshReview(pending.courseId, { bump: false, resolvedBy: req.user.username });
    await logAction('ASSIGNMENT_REJECTED', log + (reason ? `: ${reason}` : ''), req.user.username, pending.submittedBy.username);
    res.json({ message: 'Request rejected.' });
  } catch (error) {
    send(res, error);
  }
});

// Whoever asked may change their request while it waits: another employee, or other hours to close.
export const updateAssignment = atomic(async (req, res) => {
  try {
    const pending = await prisma.pendingAssignment.findUnique({ where: { id: req.params.id }, include: withNames });
    if (!pending) fail('This request no longer exists.', 404);
    if (pending.submittedById !== req.user.id) fail('Only whoever sent this request can change it.', 403);
    if (pending.status !== 'PENDING') fail('This request was already decided.', 409);
    const data = {},
      before = requestLabel(pending);
    if (['ASSIGN', 'REPLACE'].includes(pending.type) && req.body.instructorId && req.body.instructorId !== pending.instructorId)
      data.instructorId = (await freeEmployee(pending.courseId, req.body.instructorId)).id;
    if (pending.type === 'CLOSE_HOURS' && req.body.hours !== undefined) {
      const assignment = await prisma.courseInstructor.findFirst({
        where: { courseId: pending.courseId, instructorId: pending.instructorId || '' }
      });
      if (!assignment) fail('This employee is no longer on the course.', 409);
      data.hours = (await closePlan(pending.courseId, assignment.id, req.body.hours)).hours;
    }
    if (!Object.keys(data).length) fail('Nothing to change.');
    const updated = await prisma.pendingAssignment.update({ where: { id: pending.id }, data, include: withNames });
    await refreshReview(pending.courseId);
    await logAction('REQUEST_CHANGED', `Changed a request on ${pending.course.name}: ${before} → ${requestLabel(updated)}`, req.user.username);
    res.json({ message: 'Request changed.', request: { id: updated.id, type: updated.type, hours: updated.hours, instructor: updated.instructor && { id: updated.instructor.id, name: updated.instructor.name } } });
  } catch (error) {
    send(res, error);
  }
});

export const undoAssignment = atomic(async (req, res) => {
  try {
    const pending = await prisma.pendingAssignment.findUnique({ where: { id: req.params.id }, include: withNames });
    if (!pending) fail('Not found', 404);
    // Whoever sent it withdraws it; admins and the main mod may remove any.
    if (pending.submittedById !== req.user.id && !canSeePayroll(req.user)) fail('Not authorized to undo this request', 403);
    if (pending.status !== 'PENDING') fail('Cannot undo processed requests');
    const claimed = await prisma.pendingAssignment.deleteMany({ where: { id: pending.id, status: 'PENDING' } });
    if (claimed.count !== 1) fail('This request has already been processed. Refresh the page.', 409);
    await prisma.notification.deleteMany({ where: { relatedId: pending.id } });
    await refreshReview(pending.courseId, { bump: false });
    await logAction('ASSIGNMENT_WITHDRAWN', `@${req.user.username} withdrew the request: ${requestLabel(pending)} in ${pending.course.name}`, req.user.username);
    res.json({ message: 'Request withdrawn' });
  } catch (error) {
    send(res, error);
  }
});

// Fetch only review details; compensation and user credentials are not needed here.
export const getAssignmentReview = async (req, res, next) => {
  try {
    const request = await prisma.pendingAssignment.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        type: true,
        status: true,
        hours: true,
        courseId: true,
        instructor: { select: { id: true, name: true } },
        course: { select: { id: true, name: true, branch: true, isOnline: true, parentCourse: { select: { isPrivate: true } } } },
        submittedBy: { select: { username: true, firstName: true, lastName: true } }
      }
    });
    if (!request) return res.status(404).json({ error: 'This request no longer exists.' });
    if (request.status !== 'PENDING')
      return res.status(409).json({ error: 'This request has already been processed. Refresh your notifications.' });
    res.json(request);
  } catch (error) {
    next(error);
  }
};
