import prisma, { atomic } from '../db/prisma.js';
import { logAction } from '../utils/logger.js';
import { approvalFields } from '../utils/cycleApproval.js';
import { approveRequest, rejectRequest } from './assignmentController.js';
import { announceCourse, pendingFor, refreshReview, requestLabel, sendResults } from '../utils/courseReview.js';

// The course review (admins and the main mod): everything waiting on one course, decided together. Each item is
// accepted (with any changes), rejected, or left for later. Rejecting a new course rejects everything on it.
// Changes to the course's details are saved with the normal edit first; the screen lists them here for the answer.
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
const DECISIONS = ['approve', 'reject', 'later'];

export const getReview = async (req, res, next) => {
  try {
    const state = await pendingFor(req.params.cycleId);
    if (!state) fail('This course no longer exists.', 404);
    const cycle = await prisma.cycle.findUnique({
      where: { id: state.cycle.id },
      include: {
        parentCourse: { select: { id: true, name: true, code: true, isPrivate: true, branches: true } },
        instructors: { include: { instructor: { select: { id: true, name: true } } } }
      }
    });
    res.json({
      cycle,
      newCycle: state.newCycle,
      creator: state.creator,
      requests: state.requests.map(r => ({
        id: r.id,
        type: r.type,
        hours: r.hours,
        label: requestLabel(r),
        instructor: r.instructor && { id: r.instructorId, name: r.instructor.name },
        replacedInstructor: r.replacedInstructor,
        submittedBy: r.submittedBy,
        createdAt: r.createdAt
      }))
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
};

export const decideReview = atomic(async (req, res) => {
  try {
    const body = req.body || {};
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    const state = await pendingFor(req.params.cycleId);
    if (!state) fail('This course no longer exists.', 404);
    const cycle = await prisma.cycle.findUnique({ where: { id: state.cycle.id } });
    const course = body.course || {};
    const courseDecision = state.newCycle ? course.decision || 'later' : 'later';
    if (!DECISIONS.includes(courseDecision)) fail('Choose accept, reject or later for the course.');
    const chosen = body.requests && typeof body.requests === 'object' ? body.requests : {};
    for (const id of Object.keys(chosen))
      if (!state.requests.some(r => r.id === id)) fail('A request changed since you opened this. Refresh and try again.', 409);
    const edited = Array.isArray(course.edited) ? course.edited.map(String).slice(0, 12) : [];
    const lines = [],
      logs = [];
    let approvedNow = false;

    if (courseDecision === 'approve') {
      const claimed = await prisma.cycle.updateMany({
        where: { id: cycle.id, approvalStatus: 'PENDING' },
        data: approvalFields(req.user)
      });
      if (!claimed.count) fail('Someone else already decided on this course. Refresh the page.', 409);
      approvedNow = true;
      lines.push({ to: cycle.createdById, text: `new course approved${edited.length ? ` (changed: ${edited.join(', ')})` : ''}` });
      logs.push(['APPROVE_CYCLE', `Approved ${cycle.name} (${cycle.branch})${edited.length ? `; changed ${edited.join(', ')}` : ''}.`]);
    } else if (courseDecision === 'reject') {
      const claimed = await prisma.cycle.updateMany({
        where: { id: cycle.id, approvalStatus: 'PENDING' },
        data: {
          approvalStatus: 'REJECTED',
          approvedById: req.user.id,
          approvedAt: new Date(),
          rejectionReason: reason || null,
          archivedAt: cycle.archivedAt || new Date(),
          archivedBy: cycle.archivedBy || req.user.username
        }
      });
      if (!claimed.count) fail('Someone else already decided on this course. Refresh the page.', 409);
      lines.push({ to: cycle.createdById, text: 'new course rejected and archived' });
      logs.push(['REJECT_CYCLE', `Rejected ${cycle.name} (${cycle.branch}) and archived it${reason ? `: ${reason}` : ''}.`]);
    }

    for (const request of state.requests) {
      const choice = chosen[request.id] || {};
      // A rejected course takes everything on it with it.
      const decision = courseDecision === 'reject' ? 'reject' : choice.decision || 'later';
      if (!DECISIONS.includes(decision)) fail('Choose accept, reject or later for each request.');
      if (decision === 'later') continue;
      const pending = await prisma.pendingAssignment.findUnique({
        where: { id: request.id },
        include: { course: true, instructor: true, submittedBy: { select: { id: true, username: true } } }
      });
      if (decision === 'approve') {
        const { changes, log } = await approveRequest(pending, choice, req.user);
        lines.push({ to: request.submittedById, text: `${requestLabel(request)}: approved${changes.length ? ' ' + changes.join(', ') : ''}` });
        logs.push(['ASSIGNMENT_APPROVED', log]);
      } else {
        const { log } = await rejectRequest(pending, req.user);
        lines.push({ to: request.submittedById, text: `${requestLabel(request)}: rejected` });
        logs.push(['ASSIGNMENT_REJECTED', log]);
      }
    }
    if (!lines.length) fail('Accept or reject at least one item, or close the review.');

    await sendResults(cycle, lines, req.user, reason);
    await refreshReview(cycle.id, { bump: false, resolvedBy: req.user.username });
    // Approved now: the branch hears a new course started (not whoever created it: they got the answer).
    if (approvedNow) await announceCourse(cycle.id, { except: [cycle.createdById, req.user.id] });
    for (const [action, description] of logs) await logAction(action, description, req.user.username);
    const left = await pendingFor(cycle.id);
    res.json({
      message: `${lines.length} decision${lines.length === 1 ? '' : 's'} saved.`,
      waiting: (left.newCycle ? 1 : 0) + left.requests.length
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});
