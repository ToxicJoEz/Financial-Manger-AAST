import { auditActor, recordCause } from '../utils/auditContext.js';
import jwt from 'jsonwebtoken';
import { canSeePayroll, branchScopeOf, canSeeBranch, visibleBranchesOf } from '../utils/access.js';
import prisma from '../db/prisma.js';
import { assertMoneyUnlocked } from '../utils/moneyLock.js';
import { assertCyclesChangeable } from '../utils/cycleLock.js';
import { assertOldOnline } from '../utils/oldOnline.js';

const INSTRUCTOR_PATHS = ['/api/auth/', '/api/my/', '/api/users/profile', '/api/activity-events', '/api/branches', '/api/notifications'];

export const protect = async (req, res, next) => {
  let token;
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      token = req.headers.authorization.split(' ')[1];
      if (!process.env.JWT_SECRET) {
        throw new Error('FATAL: JWT_SECRET environment variable is not defined.');
      }
      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      const user = await prisma.user.findUnique({
        where: { id: decoded.id },
        select: {
          id: true,
          username: true,
          role: true,
          email: true,
          firstName: true,
          lastName: true,
          isActive: true,
          isBanned: true,
          canManageBooks: true,
          canPlacementTest: true,
          branchScope: true,
          branches: true,
          instructorId: true
        }
      });

      if (!user) {
        res.status(401);
        throw new Error('User no longer exists');
      }

      auditActor(user, decoded.authMethod);
      if (user.isBanned || !user.isActive) {
        res.status(403);
        throw new Error('Account disabled or banned');
      }

      // Instructor accounts can only use sign-in, their profile and My courses; everything else is refused.
      if (user.role === 'instructor' && !INSTRUCTOR_PATHS.some(path => req.originalUrl.startsWith(path))) {
        res.status(403);
        throw new Error('Instructor accounts can only use My courses.');
      }
      req.user = user;
      next();
    } catch (error) {
      // The log keeps the exact reason (expired token, deleted or banned account); banned accounts are told so.
      recordCause(error);
      const banned = res.statusCode === 403;
      res.status(banned ? 403 : 401);
      next(new Error(banned ? error.message : 'Not authorized, token failed or expired'));
    }
  } else {
    res.status(401);
    next(new Error('Not authorized, no token provided'));
  }
};

export const modOrAbove = (req, res, next) => {
  if (req.user && (req.user.role === 'admin' || req.user.role === 'mod')) {
    next();
  } else {
    res.status(403);
    next(new Error('Not authorized. This action requires Mod or Admin privileges.'));
  }
};

// Payroll (salaries, rates, payment batches) is for admins and the main mod only, never branch mods.
export const payrollManager = (req, res, next) => {
  if (canSeePayroll(req.user)) next();
  else {
    res.status(403);
    next(new Error('Payroll is handled by admins and the main mod.'));
  }
};
// The same people (admins and the main mod), with a reason that names what was refused.
export const managersOnly = reason => (req, res, next) => {
  if (canSeePayroll(req.user)) next();
  else {
    res.status(403);
    next(new Error(`Only admins and the main mod can ${reason}.`));
  }
};

// Routes about a cycle's students (enrollments, their payments and books, removed students).
const studentRoute = path => /^\/[^/]+\/(enrollments|removed-enrollments)(\/|$)/.test(path);
// Routes about a cycle's employees; for branch mods each one only sends a request to the main mod and admins.
const teamRoute = path => /^\/[^/]+\/instructors(\/|$)/.test(path);
// Branch mods and users only reach cycles in their branches: any route with a cycle :id checks it first.
export const cycleInBranch = async (req, res, next, id) => {
  try {
    if (req.method !== 'GET') await assertOldOnline(req.user, [String(id)]);
    if (!visibleBranchesOf(req.user)) return next();
    const cycle = await prisma.cycle.findUnique({ where: { id: String(id) }, select: { branch: true } });
    if (cycle && !canSeeBranch(req.user, cycle.branch)) return res.status(404).json({ error: 'Cycle not found.' });
    // Branch mods change only cycles they created: students until the main mod checks the cycle's money, the
    // cycle's details until the main mod approves it.
    if (cycle && req.method !== 'GET')
      await assertCyclesChangeable(
        req.user,
        [String(id)],
        studentRoute(req.path) ? 'students' : teamRoute(req.path) ? 'team' : 'details'
      );
    next();
  } catch (error) {
    next(error);
  }
};
// For bulk actions: every selected cycle must be in the branch mod's branch.
export const cyclesInBranch = async (user, ids) => {
  await assertOldOnline(user, ids);
  const scope = branchScopeOf(user);
  if (!scope || !Array.isArray(ids) || !ids.length) return;
  const outside = await prisma.cycle.count({ where: { id: { in: ids.map(String) }, branch: { not: scope } } });
  if (outside) throw Object.assign(new Error('Some selected cycles are outside your branch.'), { status: 403 });
  await assertCyclesChangeable(user, ids.map(String));
};
export const bulkCyclesInBranch = async (req, res, next) => {
  try {
    await cyclesInBranch(
      req.user,
      req.body?.ids ?? (typeof req.query.ids === 'string' ? req.query.ids.split(',') : [])
    );
    next();
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
};

// Branch mods cannot remove or archive students who also study in another branch.
export const studentsInBranch = async (req, res, next) => {
  try {
    const scope = branchScopeOf(req.user);
    if (!scope) return next();
    const ids = req.params.id ? [req.params.id] : Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (!ids.length) return next();
    const outside = await prisma.enrollment.count({
      where: { studentId: { in: ids }, course: { branch: { not: scope } } }
    });
    if (outside)
      return res
        .status(403)
        .json({ error: 'This student also studies in another branch. Ask the main mod to remove or archive them.' });
    // Removing or archiving a student touches every cycle they are in: each must be one this branch mod may change.
    const cycles = await prisma.enrollment.findMany({ where: { studentId: { in: ids } }, select: { courseId: true } });
    await assertCyclesChangeable(
      req.user,
      cycles.map(c => c.courseId),
      'students'
    );
    next();
  } catch (error) {
    next(error);
  }
};

// Deleting cycles or students would remove money the main mod already confirmed: branch mods are stopped.
export const confirmedMoneyGuard = kind => async (req, res, next) => {
  try {
    const ids = req.params.id ? [req.params.id] : Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    await assertMoneyUnlocked(req.user, kind === 'cycle' ? { cycleIds: ids } : { studentIds: ids });
    next();
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
};

// Umbrellas, team accounts, the activity log and other shared setup: admins and the main mod only.
export const mainManager = (req, res, next) => {
  if (canSeePayroll(req.user)) next();
  else {
    res.status(403);
    next(new Error('Only admins and the main mod can do this.'));
  }
};
// Branch mods get no notifications (users keep theirs, e.g. answers to their employee requests).
export const notBranchMod = (req, res, next) => {
  if (branchScopeOf(req.user)) {
    res.status(403);
    return next(new Error('Notifications are handled by the main mod.'));
  }
  next();
};

// Branch mods have limited power: they add students and record payments (marking them paid). Taking anything away
// (removing, archiving or deleting students, undoing payments, marking books unpaid) is for the main mod or an admin.
export const branchModsCannot = (what, when = () => true) => (req, res, next) => {
  if (branchScopeOf(req.user) && when(req))
    return res.status(403).json({
      error: `Branch mods can add students and mark them paid, but not ${what}. Ask the main mod or an admin.`
    });
  next();
};
export const noStudentRemovalByBranchMod = branchModsCannot('remove students');

export const adminOnly = (req, res, next) => {
  if (req.user && req.user.role === 'admin') {
    next();
  } else {
    res.status(403);
    next(new Error('Not authorized. This action requires Admin privileges.'));
  }
};
