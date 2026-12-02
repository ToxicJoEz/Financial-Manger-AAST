import { rememberTeaching } from '../utils/teachingRates.js';
import { cycleLocks } from '../utils/cycleLock.js';
import { isOldOnline, moveOldChain, RETIRED_BY } from '../utils/oldOnline.js';
import { assertMoneyUnlocked } from '../utils/moneyLock.js';
import { randomUUID } from 'node:crypto';
import { assertPrivateSeat, assertUmbrellaBranch, levelFor, levelLink, namedCycle } from '../utils/privateCourses.js';
import { announceCycleDecision, approvalFields, requestCycleApproval } from '../utils/cycleApproval.js';
import { PRIVATE_SEAT_LIMIT } from '../utils/privateSeat.js';
import { enrollmentTerms } from '../utils/enrollmentTerms.js';
import { permanentlyRemoveEnrollment } from '../utils/removeEnrollment.js';
import { createStudentHandler } from './studentController.js';
import { activeBookInclude } from '../utils/bookPayments.js';
import { cycleSchedule } from '../utils/cycleSchedule.js';
import { assertWithinFee, financialChoice } from '../utils/tuition.js';
import { savePayrollRecord } from '../utils/payrollRecord.js';
import { closePlan, closeEmployeeHours, reopenEmployeeHours, reverseCompletionEarnings } from '../utils/closeHours.js';
import { courseView, enrollmentView, hidePayroll, isManager, paymentSummaryInclude } from '../utils/courseView.js';
import { canSeePayroll, branchScopeOf, cycleBranchWhere } from '../utils/access.js';
import { paymentFields } from '../utils/studentProfile.js';
import { openingBalance } from '../utils/paymentLedger.js';
import { moneyMinor } from '../utils/numbers.js';
import { numberValue } from '../utils/numbers.js';
import prisma, { atomic, Prisma } from '../db/prisma.js';
import { logAction } from '../utils/logger.js';

const CYCLE_STATUSES = ['', 'active', 'finished', 'tuition-due', 'payroll-due', 'pending', 'unassigned', 'archived'];
const cycleInclude = user => ({
  previousCycle: { select: { id: true, name: true } },
  nextCycles: { select: { id: true, name: true }, orderBy: { startDate: 'asc' } },
  retainedIncome: true,
  parentCourse: true,
  ...(canSeePayroll(user) ? { payrollEarnings: { include: { batch: true } } } : {}),
  instructors: { include: { instructor: true } },
  pendingAssignments: {
    where: { status: 'PENDING' },
    include: {
      instructor: true,
      submittedBy: { select: { id: true, username: true, firstName: true, lastName: true, avatar: true, role: true } }
    }
  },
  enrollments: {
    include: { student: true, bookPayments: activeBookInclude, payments: paymentSummaryInclude },
    orderBy: { enrolledAt: 'asc' }
  }
});
const cycleOut = (course, user) => {
  const { payrollEarnings, ...rest } = course;
  return courseView(
    {
      ...rest,
      ...(canSeePayroll(user)
        ? {
            payrollEarnings: (payrollEarnings || []).map(e => ({
              id: e.id,
              amount: Number(e.amountMinor) / 100,
              status: e.batch?.status || 'UNPAID'
            }))
          }
        : {})
    },
    user
  );
};
// Marks tuition payments, book payments and enrollments the main mod has confirmed in Checks.
// Branch mods cannot change confirmed money, so the screens lock those actions.
async function withConfirmations(cycles) {
  const paymentIds = [],
    bookIds = [];
  for (const cycle of cycles)
    for (const e of cycle.enrollments || []) {
      for (const p of e.paymentSummary || []) paymentIds.push(p.id);
      if (e.books?.id) bookIds.push(e.books.id);
    }
  if (!paymentIds.length && !bookIds.length) return cycles;
  const checks = await prisma.moneyCheck.findMany({
    where: {
      OR: [
        { kind: 'PAYMENT', recordId: { in: paymentIds } },
        { kind: 'BOOK', recordId: { in: bookIds } }
      ]
    },
    select: { kind: true, recordId: true }
  });
  const confirmed = new Set(checks.map(c => `${c.kind}:${c.recordId}`));
  return cycles.map(cycle => ({
    ...cycle,
    enrollments: (cycle.enrollments || []).map(e => {
      const paymentSummary = (e.paymentSummary || []).map(p => ({ ...p, confirmed: confirmed.has(`PAYMENT:${p.id}`) }));
      const books = e.books?.id ? { ...e.books, confirmed: confirmed.has(`BOOK:${e.books.id}`) } : e.books;
      return {
        ...e,
        paymentSummary,
        books,
        moneyConfirmed: paymentSummary.some(p => p.confirmed) || Boolean(books?.confirmed)
      };
    })
  }));
}
// For branch mods: why a cycle is read-only for them (not theirs, or its money was checked), so screens lock it.
async function withLocks(user, cycles) {
  const list = Array.isArray(cycles) ? cycles : [cycles];
  const ids = list.map(c => c.id);
  const [locks, studentLocks, teamLocks] = await Promise.all([
    cycleLocks(user, ids),
    cycleLocks(user, ids, 'students'),
    cycleLocks(user, ids, 'team')
  ]);
  // lockedReason: the cycle's details are locked; studentsLockedReason: its students are locked too;
  // teamLockedReason: employee requests are closed too.
  const out = list.map(c => ({
    ...c,
    lockedReason: locks.get(c.id) || null,
    studentsLockedReason: studentLocks.get(c.id) || null,
    teamLockedReason: teamLocks.get(c.id) || null,
    mine: c.createdById === user.id
  }));
  return Array.isArray(cycles) ? out : out[0];
}
// Cycles where at least one counted student still owes tuition (the same rule as the cycle cards).
async function tuitionDueIds(parentCourseId) {
  const rows = await prisma.$queryRaw(Prisma.sql`SELECT DISTINCT e."courseId" AS id FROM "Enrollment" e
    JOIN "Cycle" c ON c.id = e."courseId"
    WHERE e."financialArchivedAt" IS NULL AND c."archivedAt" IS NULL
      AND COALESCE(e."customFee", c."courseFee") - e."amountPaid" > 0
      ${parentCourseId ? Prisma.sql`AND c."parentCourseId" = ${parentCourseId}` : Prisma.empty}`);
  return rows.map(r => r.id);
}
const payrollDueWhere = {
  archivedAt: null,
  payrollEarnings: {
    some: { amountMinor: { gt: 0n }, OR: [{ batchId: null }, { batch: { status: { not: 'PAID' } } }] }
  }
};
function startRange(from, to) {
  const range = {};
  for (const [key, value] of [
    ['gte', from],
    ['lt', to]
  ]) {
    if (value === undefined || value === '') continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)))
      throw Object.assign(new Error('Choose valid dates.'), { status: 400 });
    const date = new Date(value + 'T00:00:00Z');
    if (key === 'lt') date.setUTCDate(date.getUTCDate() + 1);
    range[key] = date;
  }
  return Object.keys(range).length ? range : null;
}

// The cycle list's filters (section or umbrella, search, branch, status, start range), shared by the list and the sheet.
async function cycleFilters(user, q) {
  const manager = isManager(user);
  const visibility = {
    ...(manager ? {} : { archivedAt: null, parentCourse: { archivedAt: null } }),
    ...cycleBranchWhere(user)
  };
  const keys = ['parentCourseId', 'section', 'search', 'branch', 'status', 'from', 'to', 'page', 'pageSize', 'ids', 'online'];
  if (keys.some(key => q[key] !== undefined && typeof q[key] !== 'string'))
    throw Object.assign(new Error('Invalid filters.'), { status: 400 });
  const parentCourseId = q.parentCourseId || null;
  // "group" or "private": every cycle of that section of Courses.
  if (q.section && !['group', 'private'].includes(q.section))
    throw Object.assign(new Error('Invalid section.'), { status: 400 });
  // "yes": online cycles only; "no": the others.
  if (q.online && !['yes', 'no'].includes(q.online))
    throw Object.assign(new Error('Invalid online filter.'), { status: 400 });
  const status = q.status || '';
  if (!CYCLE_STATUSES.includes(status)) throw Object.assign(new Error('Invalid status filter.'), { status: 400 });
  if (!manager && status === 'archived')
    throw Object.assign(new Error('Only managers can view archived cycles.'), { status: 403 });
  const payroll = canSeePayroll(user);
  if (!payroll && status === 'payroll-due')
    throw Object.assign(new Error('Employee payments are not available to you.'), { status: 403 });
  const page = Number(q.page ?? 1),
    pageSize = Number(q.pageSize ?? 24);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)
    throw Object.assign(new Error('Invalid page.'), { status: 400 });
  const search = (q.search || '').trim().slice(0, 160);
  const phoneSearch = /^[+\d\s()-]{3,}$/.test(search) ? search.replace(/[^\d+]/g, '') : '';
  const range = startRange(q.from, q.to);
  const scope = {
    ...visibility,
    ...(parentCourseId ? { parentCourseId } : {}),
    // The tabs count what the branch and online filters show, so a tab's number matches its list.
    ...(q.online ? { isOnline: q.online === 'yes' } : {}),
    AND: q.branch ? [{ branch: q.branch }] : [],
    ...(q.section ? { parentCourse: { ...(visibility.parentCourse || {}), isPrivate: q.section === 'private' } } : {})
  };
  const tuitionIds = await tuitionDueIds(parentCourseId);
  const statusWhere = {
    '': { archivedAt: null },
    active: { archivedAt: null, isFinished: false },
    finished: { archivedAt: null, isFinished: true },
    'tuition-due': { archivedAt: null, id: { in: tuitionIds } },
    'payroll-due': payrollDueWhere,
    // Waiting for the main mod: employee requests, or a new cycle a branch mod created.
    pending: {
      archivedAt: null,
      OR: [{ pendingAssignments: { some: { status: 'PENDING' } } }, { approvalStatus: 'PENDING' }]
    },
    unassigned: { archivedAt: null, isFinished: false, instructors: { none: {} } },
    archived: { archivedAt: { not: null } }
  };
  const filters = [
    scope,
    statusWhere[status],
    ...(search
      ? [
          {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { branch: { contains: search, mode: 'insensitive' } },
              { instructors: { some: { instructor: { name: { contains: search, mode: 'insensitive' } } } } },
              // Students by name or phone number.
              {
                enrollments: {
                  some: {
                    deletedAt: null,
                    student: {
                      deletedAt: null,
                      OR: [
                        { name: { contains: search, mode: 'insensitive' } },
                        { englishName: { contains: search, mode: 'insensitive' } },
                        ...(phoneSearch ? [{ mobile: { contains: phoneSearch } }] : [])
                      ]
                    }
                  }
                }
              }
            ]
          }
        ]
      : []),
    ...(range ? [{ startDate: range }] : [])
  ];
  // Just-added cycles, by id: shown on top right after creating them, whatever the other filters are.
  const ids = q.ids ? String(q.ids).split(',').filter(Boolean).slice(0, 500) : null;
  const where = ids ? { AND: [visibility, { id: { in: ids } }] } : { AND: filters };
  return { where, scope, statusWhere, manager, payroll, page, pageSize, parentCourseId };
}

// One cycle by id, or one page of cycles with the filters and tab counts worked out in the database.
export const getCourses = async (req, res) => {
  try {
    const manager = isManager(req.user);
    const visibility = {
      ...(manager ? {} : { archivedAt: null, parentCourse: { archivedAt: null } }),
      ...cycleBranchWhere(req.user)
    };
    if (req.params.id) {
      const course = await prisma.cycle.findFirst({
        where: { id: req.params.id, ...visibility },
        include: cycleInclude(req.user)
      });
      return course
        ? res.json(await withLocks(req.user, (await withConfirmations([cycleOut(course, req.user)]))[0]))
        : res.status(404).json({ error: 'Cycle not found.' });
    }
    const q = req.query;
    const { where, scope, statusWhere, payroll, page, pageSize, parentCourseId } = await cycleFilters(req.user, q);
    // "Select range" picks every matching cycle, not only the page on screen.
    if (q.idsOnly === '1') {
      const ids = await prisma.cycle.findMany({ where, select: { id: true }, take: 1000 });
      return res.json({ ids: ids.map(c => c.id) });
    }
    const count = extra => prisma.cycle.count({ where: { AND: [scope, extra] } });
    const [total, rows, all, active, finished, tuitionDue, payrollDue, pending, archived] = await Promise.all([
      prisma.cycle.count({ where }),
      prisma.cycle.findMany({
        where,
        include: cycleInclude(req.user),
        // Linked levels list together (newest chain first, levels in order inside it).
        orderBy: [
          { parentCourse: { name: 'asc' } },
          { chainStart: { sort: 'desc', nulls: 'last' } },
          { chainId: 'asc' },
          { startDate: 'asc' },
          { sequence: 'asc' },
          { id: 'asc' }
        ],
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      count(statusWhere['']),
      count(statusWhere.active),
      count(statusWhere.finished),
      count(statusWhere['tuition-due']),
      payroll ? count(payrollDueWhere) : 0,
      count(statusWhere.pending),
      manager ? count(statusWhere.archived) : 0
    ]);
    res.json({
      rows: await withLocks(req.user, await withConfirmations(rows.map(course => cycleOut(course, req.user)))),
      total,
      page,
      pageSize,
      counts: {
        all,
        active,
        finished,
        tuitionDue,
        pending,
        ...(payroll ? { payrollDue } : {}),
        ...(manager ? { archived } : {})
      }
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
};

export const createCourse = atomic(async (req, res, next) => {
  try {
    const { parentCourseId, cycleNumber, details, branch, startDate, endDate, totalHours, courseFee } = req.body;
    const parent = await prisma.course.findUnique({ where: { id: parentCourseId || '' } });
    if (!parent || parent.archivedAt) return res.status(400).json({ error: 'Choose an available parent course.' });
    // Assigning sets a rate, so branch mods request the employee on the cycle instead.
    if (req.body.instructorId && !canSeePayroll(req.user))
      return res
        .status(403)
        .json({ error: 'Create the cycle first, then request its employee. The main mod or an admin sets the rate.' });
    const scope = { numberingKey: parent.id, prefix: parent.name };
    const number = levelFor(parent, cycleNumber);
    if (typeof branch !== 'string' || !branch.trim()) return res.status(400).json({ error: 'Branch is required.' });
    assertUmbrellaBranch(parent, branch.trim().toUpperCase());
    if (branchScopeOf(req.user) && branch.trim().toUpperCase() !== branchScopeOf(req.user))
      return res.status(403).json({ error: `You can only create cycles in ${branchScopeOf(req.user)}.` });
    // The start date names the cycle ("KET 1 - November 2026"), so it is required.
    if (!startDate) return res.status(400).json({ error: 'Choose the start date. It gives the cycle its name.' });
    const start = new Date(startDate),
      end = endDate ? new Date(endDate) : null;
    if (!Number.isFinite(start.getTime()) || (end && !Number.isFinite(end.getTime())) || (start && end && end < start))
      return res.status(400).json({ error: 'Choose valid dates; end date cannot precede start date.' });
    const naming = await namedCycle({
      prefix: scope.prefix,
      numberingKey: scope.numberingKey,
      branch: branch.trim().toUpperCase(),
      level: number,
      startDate: start
    });
    // "Create next level": linked to the cycle it follows (same umbrella and branch), with chosen students carried over.
    const id = randomUUID();
    const link = await levelLink({
      previousCycleId: req.body.previousCycleId || null,
      numberingKey: scope.numberingKey,
      branch: branch.trim().toUpperCase(),
      id,
      startDate: start
    });
    const carried = Array.isArray(req.body.studentIds) ? [...new Set(req.body.studentIds.map(String))] : [];
    if (carried.length && !link.previousCycleId)
      return res.status(400).json({ error: 'Students can only be carried over into a next level.' });
    if (carried.length) {
      const enrolled = await prisma.enrollment.count({
        where: {
          courseId: link.previousCycleId,
          studentId: { in: carried },
          deletedAt: null,
          student: { deletedAt: null }
        }
      });
      if (enrolled !== carried.length)
        return res.status(400).json({ error: 'Only students of the previous level can be carried over.' });
      if (parent.isPrivate && carried.length > PRIVATE_SEAT_LIMIT)
        return res.status(409).json({ error: `A private cycle holds at most ${PRIVATE_SEAT_LIMIT} students.` });
    }
    const cycle = await prisma.cycle.create({
      data: {
        id,
        ...link,
        ...cycleSchedule(req.body),
        parentCourseId,
        numberingKey: scope.numberingKey,
        cycleNumber: number,
        ...naming,
        details,
        branch: branch.trim().toUpperCase(),
        startDate: start,
        endDate: end,
        totalHours:
          totalHours === undefined || totalHours === null || totalHours === ''
            ? null
            : numberValue(totalHours, 'Cycle hours'),
        courseFee: Number(moneyMinor(courseFee || 0, 'Tuition fee')) / 100,
        createdById: req.user.id,
        ...approvalFields(req.user)
      },
      include: { parentCourse: true }
    });
    if (req.body.instructorId) {
      const employee = await prisma.instructor.findFirst({ where: { id: req.body.instructorId, archivedAt: null } });
      if (!employee) return res.status(400).json({ error: 'Choose an active employee.' });
      const rate = Number(moneyMinor(req.body.hourlyRate, 'Hourly rate')) / 100;
      await prisma.courseInstructor.create({
        data: { courseId: cycle.id, instructorId: employee.id, hourlyRate: rate }
      });
      await rememberTeaching({ cycleId: cycle.id, instructorId: employee.id, hourlyRate: rate });
    }
    // Carried-over students start unpaid at the standard fee; payments are recorded on the cycle afterwards.
    for (const studentId of carried)
      await prisma.enrollment.create({ data: { courseId: cycle.id, studentId, amountPaid: 0 } });
    await logAction(
      'CREATE_CYCLE',
      `Created ${cycle.name} (${cycle.branch}${cycle.isOnline ? ', online' : ''}) under ${parent.code || parent.name}${link.previousCycleId ? ' as a next level' : ''}${carried.length ? `; ${carried.length} students carried over unpaid` : ''}${cycle.approvalStatus === 'PENDING' ? '; waiting for approval' : ''}`,
      req.user.username
    );
    await requestCycleApproval(cycle, req.user);
    res.status(201).json(hidePayroll(cycle, req.user));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

export const updateCourse = atomic(async (req, res, next) => {
  try {
    const cycle = await prisma.cycle.findUnique({
      where: { id: req.params.id },
      include: { enrollments: true, parentCourse: true }
    });
    if (!cycle) return res.status(404).json({ error: 'Cycle not found.' });
    const body = req.body;
    if (body.parentCourseId !== undefined && body.parentCourseId !== cycle.parentCourseId)
      return res.status(400).json({ error: 'Cycles cannot be moved to another course.' });
    if (
      (body.isFinished !== undefined && body.isFinished !== cycle.isFinished) ||
      (body.isPaid !== undefined && body.isPaid !== cycle.isPaid) ||
      (body.payrollMonth !== undefined && body.payrollMonth !== cycle.payrollMonth)
    )
      return res
        .status(400)
        .json({ error: 'Use the dedicated completion or payment action to change accounting state.' });
    const data = cycleSchedule(body, cycle);
    if (body.cycleNumber !== undefined) data.cycleNumber = levelFor(cycle.parentCourse, body.cycleNumber);
    if (body.branch !== undefined) {
      if (typeof body.branch !== 'string' || !body.branch.trim())
        return res.status(400).json({ error: 'Branch is required.' });
      data.branch = body.branch.trim().toUpperCase();
      if (branchScopeOf(req.user) && data.branch !== branchScopeOf(req.user))
        return res.status(403).json({ error: `Cycles stay in ${branchScopeOf(req.user)}.` });
      if (data.branch !== cycle.branch) assertUmbrellaBranch(cycle.parentCourse, data.branch);
    }
    if (body.details !== undefined) data.details = body.details;
    for (const key of ['startDate', 'endDate'])
      if (body[key] !== undefined) {
        data[key] = body[key] ? new Date(body[key]) : null;
        if (data[key] && !Number.isFinite(data[key].getTime()))
          return res.status(400).json({ error: 'Choose valid dates.' });
      }
    const start = data.startDate === undefined ? cycle.startDate : data.startDate,
      end = data.endDate === undefined ? cycle.endDate : data.endDate;
    if (!start) return res.status(400).json({ error: 'A cycle needs a start date. It gives the cycle its name.' });
    if (start && end && end < start) return res.status(400).json({ error: 'End date cannot precede start date.' });
    // Level, branch or start month changes rename the cycle (and may change its "(n)").
    const level = data.cycleNumber !== undefined ? data.cycleNumber : cycle.cycleNumber,
      branchNow = data.branch ?? cycle.branch;
    if (
      level !== cycle.cycleNumber ||
      branchNow !== cycle.branch ||
      !cycle.startDate ||
      start.toISOString().slice(0, 7) !== cycle.startDate.toISOString().slice(0, 7)
    )
      Object.assign(
        data,
        await namedCycle({
          prefix: cycle.parentCourse.name,
          numberingKey: cycle.numberingKey,
          branch: branchNow,
          level,
          startDate: start,
          exceptId: cycle.id
        })
      );
    if (body.totalHours !== undefined)
      data.totalHours =
        body.totalHours === null || body.totalHours === '' ? null : numberValue(body.totalHours, 'Cycle hours');
    if (body.courseFee !== undefined) {
      data.courseFee = Number(moneyMinor(body.courseFee || 0, 'Tuition fee')) / 100;
      for (const enrollment of cycle.enrollments)
        if (enrollment.customFee === null) assertWithinFee(enrollment.amountPaid, data.courseFee);
    }
    // Linked levels keep their order: a level cannot start before the one it follows, or after the one that follows it.
    if (data.startDate) {
      const [before, after] = await Promise.all([
        cycle.previousCycleId
          ? prisma.cycle.findUnique({ where: { id: cycle.previousCycleId }, select: { startDate: true } })
          : null,
        prisma.cycle.findFirst({
          where: { previousCycleId: cycle.id, startDate: { lt: data.startDate } },
          select: { name: true }
        })
      ]);
      if (before?.startDate && data.startDate < before.startDate)
        return res.status(400).json({ error: 'A next level cannot start before the level it follows.' });
      if (after)
        return res.status(400).json({ error: `This level cannot start after ${after.name}, which follows it.` });
    }
    // An admin moving a course out of the old Online branch brings it back from the archive; it stays online unless
    // they say otherwise, and the levels linked to it move with it.
    const movingOld = isOldOnline(cycle.branch) && Boolean(data.branch) && !isOldOnline(data.branch);
    if (movingOld) {
      if (cycle.archivedBy === RETIRED_BY) Object.assign(data, { archivedAt: null, archivedBy: null });
      if (body.isOnline === undefined) Object.assign(data, { isOnline: true, venue: null });
    }
    // Linked levels stay in one branch; the first level's start date orders its whole chain.
    if (
      data.branch &&
      data.branch !== cycle.branch &&
      !movingOld &&
      (cycle.previousCycleId || (await prisma.cycle.count({ where: { previousCycleId: cycle.id } })))
    )
      return res.status(409).json({ error: 'Linked levels stay in one branch.' });
    if ((cycle.chainId || cycle.id) === cycle.id && data.startDate)
      await prisma.cycle.updateMany({ where: { chainId: cycle.id }, data: { chainStart: data.startDate } });
    const updated = await prisma.cycle.update({
      where: { id: cycle.id },
      data,
      include: { parentCourse: true }
    });
    const linkedMoved = movingOld ? await moveOldChain(cycle, data.branch) : 0;
    await logAction('UPDATE_CYCLE', `Updated ${updated.name}${movingOld ? `; moved from the old Online branch to ${updated.branch}${linkedMoved ? ` with ${linkedMoved} linked levels` : ''}` : ''}${updated.isOnline !== cycle.isOnline ? (updated.isOnline ? '; marked online' : '; no longer online') : ''}; financial snapshots retained.`, req.user.username);
    res.json(hidePayroll(updated, req.user));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

export const deleteCourse = atomic(async (req, res, next) => {
  try {
    const course = await prisma.cycle.findUnique({ where: { id: req.params.id } });
    if (!course) return res.status(404).json({ error: 'Course not found.' });
    await prisma.cycle.update({
      where: { id: course.id },
      data: { archivedAt: course.archivedAt || new Date(), archivedBy: course.archivedBy || req.user.username }
    });
    await logAction(
      'ARCHIVE_COURSE',
      `Archived ${course.name}; tuition and payroll records retained.`,
      req.user.username
    );
    res.json({ message: 'Course archived. Tuition and payroll history have been preserved.' });
  } catch (error) {
    next(error);
  }
});

export const assignInstructor = atomic(async (req, res) => {
  try {
    const { id } = req.params;
    const { instructorId, hourlyRate } = req.body;

    const course = await prisma.cycle.findUnique({ where: { id } });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (course.archivedAt || course.isFinished)
      return res.status(409).json({ error: 'Reopen an unarchived course before changing its teaching team.' });
    if (!instructorId) return res.status(400).json({ error: 'Employee is required.' });

    const instructor = await prisma.instructor.findUnique({ where: { id: instructorId } });
    if (!instructor || instructor.archivedAt) return res.status(404).json({ error: 'Employee not found' });

    // Staff without payroll access (users and branch mods) request changes; a main manager sets the rate.
    if (!canSeePayroll(req.user)) {
      const existingPending = await prisma.pendingAssignment.findFirst({
        where: { courseId: id, instructorId, type: 'ASSIGN', status: 'PENDING' }
      });
      if (existingPending) {
        return res.status(400).json({ error: 'A pending assignment request already exists for this instructor.' });
      }

      const alreadyAssigned = await prisma.courseInstructor.findFirst({
        where: { courseId: id, instructorId }
      });
      if (alreadyAssigned) {
        return res.status(400).json({ error: 'Employee is already assigned to this course.' });
      }

      const pending = await prisma.pendingAssignment.create({
        data: {
          courseId: id,
          instructorId,
          type: 'ASSIGN',
          submittedById: req.user.id
        },
        include: {
          instructor: true,
          course: true,
          submittedBy: {
            select: {
              id: true,
              username: true,
              firstName: true,
              lastName: true,
              avatar: true,
              role: true
            }
          }
        }
      });

      const mods = await prisma.user.findMany({
        where: { OR: [{ role: 'admin' }, { role: 'mod', branchScope: null }] }
      });
      const notifications = mods.map(m => ({
        userId: m.id,
        title: 'Pending Assignment',
        message: `<span class="font-bold text-blue-600">@${pending.submittedBy.username}</span> requested to assign <span class="font-bold text-emerald-600">${pending.instructor ? pending.instructor.name : 'instructor'}</span> to <span class="font-bold text-emerald-600">${pending.course.name}</span>.`,
        type: 'ASSIGNMENT_REQUEST',
        relatedId: pending.id
      }));
      if (notifications.length > 0) {
        await prisma.notification.createMany({ data: notifications });
      }
      await logAction(
        'ASSIGN_INSTRUCTOR_PENDING',
        `Requested to assign ${instructor.name} to course ${course.name}`,
        req.user.username
      );
      return res.json(hidePayroll({ message: 'Request submitted for approval.', pending }, req.user));
    } else {
      if (hourlyRate === undefined || isNaN(numberValue(hourlyRate)) || numberValue(hourlyRate) < 0) {
        return res.status(400).json({ error: 'A valid non-negative hourly rate is required for assignment' });
      }

      const updated = await prisma.courseInstructor.create({
        data: {
          courseId: id,
          instructorId: instructorId,
          hourlyRate: numberValue(hourlyRate)
        },
        include: { instructor: true }
      });
      await rememberTeaching({ cycleId: id, instructorId, hourlyRate: updated.hourlyRate });
      await logAction(
        'ASSIGN_INSTRUCTOR',
        `Assigned instructor ${instructor.name} to course ${course.name} at ${numberValue(hourlyRate)} EGP/hr`,
        req.user.username
      );
      return res.json(updated);
    }
  } catch (error) {
    if (error.code === 'P2002') return res.status(400).json({ error: 'Employee is already assigned to this course.' });
    res.status(400).json({ error: error.message });
  }
});

export const removeInstructor = atomic(async (req, res) => {
  try {
    const { id, courseInstructorId } = req.params;

    const course = await prisma.cycle.findUnique({ where: { id } });
    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (course.archivedAt || course.isFinished)
      return res.status(409).json({ error: 'Reopen an unarchived course before changing its teaching team.' });

    const assignment = await prisma.courseInstructor.findUnique({
      where: { id: courseInstructorId },
      include: { instructor: true }
    });
    if (!assignment || assignment.courseId !== id)
      return res.status(404).json({ error: 'Employee assignment not found for this course.' });
    if (assignment.closedAt)
      return res
        .status(409)
        .json({ error: `${assignment.instructor?.name || 'This employee'}'s hours are closed. Reopen them first.` });

    if (!canSeePayroll(req.user)) {
      const existingPending = await prisma.pendingAssignment.findFirst({
        where: {
          courseId: id,
          instructorId: assignment.instructorId,
          type: 'REMOVE',
          status: 'PENDING'
        }
      });
      if (existingPending) {
        return res.status(400).json({ error: 'A pending removal request already exists for this instructor.' });
      }

      const pending = await prisma.pendingAssignment.create({
        data: {
          courseId: id,
          instructorId: assignment.instructorId,
          type: 'REMOVE',
          submittedById: req.user.id
        },
        include: {
          course: true,
          instructor: true,
          submittedBy: {
            select: { id: true, username: true, firstName: true, lastName: true, avatar: true, role: true }
          }
        }
      });

      const mods = await prisma.user.findMany({
        where: { OR: [{ role: 'admin' }, { role: 'mod', branchScope: null }] }
      });
      const notifications = mods.map(m => ({
        userId: m.id,
        title: 'Pending Removal Request',
        message: `<span class="font-bold text-blue-600">@${req.user.username}</span> requested to remove <span class="font-bold text-red-600">${assignment.instructor ? assignment.instructor.name : 'instructor'}</span> from <span class="font-bold text-emerald-600">${course.name}</span>.`,
        type: 'ASSIGNMENT_REQUEST',
        relatedId: pending.id
      }));
      if (notifications.length > 0) {
        await prisma.notification.createMany({ data: notifications });
      }

      const instName = assignment.instructor ? assignment.instructor.name : assignment.instructorId;
      await logAction(
        'REMOVE_INSTRUCTOR_PENDING',
        `Requested removal of ${instName} from course ${course.name}`,
        req.user.username
      );
      return res.json(hidePayroll({ message: 'Removal request submitted for approval.', pending }, req.user));
    } else {
      await prisma.courseInstructor.delete({
        where: { id: courseInstructorId }
      });
      const instName = assignment.instructor ? assignment.instructor.name : assignment.instructorId;
      await logAction(
        'REMOVE_INSTRUCTOR',
        `Removed instructor ${instName} from course ${course.name}`,
        req.user.username
      );
      return res.json({ message: 'Employee removed' });
    }
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

export const markFinished = atomic(async (req, res) => {
  try {
    const { id } = req.params;
    const { totalHours, instructorHours } = req.body;
    if (req.body.payrollMonth !== undefined)
      return res.status(400).json({ error: 'Payroll is no longer assigned to a month. Omit payrollMonth.' });

    const course = await prisma.cycle.findUnique({
      where: { id },
      include: {
        instructors: {
          include: { instructor: true }
        }
      }
    });

    if (!course) return res.status(404).json({ error: 'Course not found' });
    if (!course.instructors || course.instructors.length === 0) {
      return res.status(400).json({ error: 'Cannot complete a course without an assigned instructor.' });
    }
    if (course.archivedAt) return res.status(409).json({ error: 'Restore the archived course before completing it.' });
    if (course.isFinished && !canSeePayroll(req.user))
      return res.status(403).json({ error: 'This cycle is already completed. Reopen it first to change its hours.' });

    const total = numberValue(totalHours);
    if (isNaN(total) || !isFinite(total) || total <= 0) {
      return res.status(400).json({ error: 'Total course hours must be a valid positive number.' });
    }

    if (
      instructorHours !== undefined &&
      (!Array.isArray(instructorHours) ||
        instructorHours.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry)))
    ) {
      return res.status(400).json({
        error:
          'Employee hour allocations must be a list of valid instructor assignments. Review the instructors and try again.'
      });
    }
    if (
      Array.isArray(instructorHours) &&
      new Set(instructorHours.map(entry => entry.courseInstructorId)).size !== instructorHours.length
    )
      return res.status(400).json({ error: 'Each instructor must appear exactly once in the hour allocation.' });
    const assignedIds = new Set(course.instructors.map(ci => ci.id));
    if (instructorHours?.some(entry => !assignedIds.has(entry.courseInstructorId))) {
      return res.status(400).json({
        error:
          'The submitted instructor assignments do not match this course. Review the assigned instructors, refresh the course, and choose the correct allocation before trying again. No changes have been saved.'
      });
    }
    // Employees whose hours were closed early keep them; the rest share the hours left.
    const closed = course.instructors.filter(ci => ci.closedAt),
      open = course.instructors.filter(ci => !ci.closedAt);
    const closedSum = closed.reduce((n, ci) => n + numberValue(ci.hoursTaught || 0), 0);
    const remaining = Math.round((total - closedSum) * 100) / 100;
    if (remaining < -0.01)
      return res
        .status(400)
        .json({ error: `Hours already closed (${closedSum} h) are more than the total course hours (${total} h).` });
    const supplied = (instructorHours || []).filter(ih => open.some(ci => ci.id === ih.courseInstructorId));
    let finalInstructorHours = [];

    if (open.length === 0) {
      if (Math.abs(remaining) > 0.01)
        return res.status(400).json({
          error: `Every employee's hours are closed (${closedSum} h). Total course hours must be ${closedSum} h.`
        });
    } else if (open.length === 1) {
      // One employee left: either hours provided or automatically given the hours left.
      const singleCi = open[0];
      const entry = supplied.find(ih => ih.courseInstructorId === singleCi.id);
      const hours = entry ? numberValue(entry.hoursTaught) : remaining;
      if (isNaN(hours) || !isFinite(hours) || hours < 0 || (!closed.length && hours <= 0))
        return res.status(400).json({ error: 'Employee hours taught must be a positive number.' });
      if (Math.abs(hours - remaining) > 0.01)
        return res.status(400).json({
          error: closed.length
            ? `${singleCi.instructor.name}'s hours (${hours}) must equal the hours left after closed hours (${remaining}).`
            : `Employee hours (${hours}) must equal total course hours (${total}).`
        });
      finalInstructorHours = [{ courseInstructorId: singleCi.id, hoursTaught: hours }];
    } else {
      if (!supplied.length)
        return res.status(400).json({ error: 'Please specify the hours taught for each instructor.' });
      for (const ih of supplied) {
        const h = numberValue(ih.hoursTaught);
        if (isNaN(h) || !isFinite(h) || h < 0)
          return res.status(400).json({ error: 'Employee hours taught must be finite non-negative numbers.' });
      }
      for (const ci of open)
        if (!supplied.some(ih => ih.courseInstructorId === ci.id))
          return res
            .status(400)
            .json({ error: `Missing hour allocation for assigned instructor '${ci.instructor.name}'.` });
      const sum = supplied.reduce((acc, curr) => acc + numberValue(curr.hoursTaught), 0);
      if (Math.abs(sum - remaining) > 0.01)
        return res.status(400).json({
          error: closed.length
            ? `Hours for the employees still open (${sum.toFixed(1)} h) must match the hours left after closed hours (${remaining.toFixed(1)} h).`
            : `Sum of distributed instructor hours (${sum.toFixed(1)} h) must exactly match total course hours (${total.toFixed(1)} h).`
        });
      finalInstructorHours = supplied.map(ih => ({
        courseInstructorId: ih.courseInstructorId,
        hoursTaught: numberValue(ih.hoursTaught)
      }));
    }

    // Atomic transaction for completion and hour allocation
    await prisma.$transaction(async tx => {
      await tx.cycle.update({
        where: { id },
        data: {
          totalHours: total,
          isFinished: true
        }
      });

      for (const ih of finalInstructorHours) {
        await tx.courseInstructor.update({
          where: { id: ih.courseInstructorId },
          data: { hoursTaught: ih.hoursTaught }
        });
      }
    });

    await savePayrollRecord(id);
    await logAction(
      'FINISH_COURSE',
      `Completed course ${course.name} with ${total} hours allocated across ${finalInstructorHours.length} instructor(s) with unpaid earnings and no payment dates`,
      req.user.username
    );

    res.json({ message: 'Course marked as finished.' });
  } catch (error) {
    res.status(error.status || 400).json({ error: error.message });
  }
});

// Admins and the main mod reopen a completed cycle. Its unpaid completion earnings are removed (hours closed
// early stay); refused while any of them is processing or paid.
export const revertFinish = atomic(async (req, res, next) => {
  try {
    const course = await prisma.cycle.findUnique({ where: { id: req.params.id } });
    if (!course) return res.status(404).json({ error: 'Course not found.' });
    if (course.archivedAt) return res.status(409).json({ error: 'Restore the archived course before reopening it.' });
    if (!course.isFinished) return res.status(409).json({ error: 'This cycle is not completed.' });
    const removed = await reverseCompletionEarnings(course.id);
    await prisma.cycle.update({ where: { id: course.id }, data: { isFinished: false } });
    await logAction(
      'REOPEN_COURSE',
      `Reopened ${course.name}; removed ${removed} unpaid employee earning(s) from its completion. Student payments retained.`,
      req.user.username
    );
    res.json({ message: 'Cycle reopened. Its unpaid employee earnings were removed.' });
  } catch (error) {
    next(error);
  }
});

const managersToNotify = () =>
  prisma.user.findMany({
    where: { OR: [{ role: 'admin' }, { role: 'mod', branchScope: null }], isActive: true, isBanned: false }
  });

// Closes one employee's hours before the cycle ends (e.g. 15 of 20), straight into unpaid payroll.
// Admins and the main mod close directly; everyone else sends a request for approval.
export const closeInstructorHours = atomic(async (req, res, next) => {
  try {
    const { id, courseInstructorId } = req.params;
    if (!canSeePayroll(req.user)) {
      const { cycle, assignment, hours } = await closePlan(id, courseInstructorId, req.body.hours);
      if (
        await prisma.pendingAssignment.findFirst({
          where: { courseId: id, instructorId: assignment.instructorId, type: 'CLOSE_HOURS', status: 'PENDING' }
        })
      )
        return res
          .status(400)
          .json({ error: `A request to close ${assignment.instructor.name}'s hours is already waiting.` });
      const pending = await prisma.pendingAssignment.create({
        data: {
          courseId: id,
          instructorId: assignment.instructorId,
          type: 'CLOSE_HOURS',
          hours,
          submittedById: req.user.id
        }
      });
      const notifications = (await managersToNotify()).map(m => ({
        userId: m.id,
        title: 'Close hours request',
        message: `<span class="font-bold text-blue-600">@${req.user.username}</span> requested to close <span class="font-bold text-emerald-600">${assignment.instructor.name}</span>'s hours at ${hours} h in <span class="font-bold text-emerald-600">${cycle.name}</span>.`,
        type: 'ASSIGNMENT_REQUEST',
        relatedId: pending.id
      }));
      if (notifications.length) await prisma.notification.createMany({ data: notifications });
      await logAction(
        'CLOSE_HOURS_PENDING',
        `Requested to close ${assignment.instructor.name}'s hours at ${hours} h in ${cycle.name}`,
        req.user.username
      );
      return res.json({ message: 'Request sent for approval.', pending: { id: pending.id } });
    }
    const { cycle, assignment, hours } = await closeEmployeeHours(
      id,
      courseInstructorId,
      req.body.hours,
      req.user.username
    );
    await logAction(
      'CLOSE_HOURS',
      `Closed ${assignment.instructor.name}'s hours at ${hours} h in ${cycle.name}; unpaid earnings recorded.`,
      req.user.username
    );
    res.json({ message: `${assignment.instructor.name}'s hours closed at ${hours} h.` });
  } catch (error) {
    next(error);
  }
});

// Admins and the main mod undo an early close while its earning is still unpaid.
export const reopenInstructorHours = atomic(async (req, res, next) => {
  try {
    const { cycle, assignment } = await reopenEmployeeHours(req.params.id, req.params.courseInstructorId);
    await logAction(
      'REOPEN_HOURS',
      `Reopened ${assignment.instructor.name}'s closed hours (${assignment.hoursTaught} h) in ${cycle.name}; unpaid earnings removed.`,
      req.user.username
    );
    res.json({ message: `${assignment.instructor.name}'s hours reopened.` });
  } catch (error) {
    next(error);
  }
});

export const getCourseEnrollments = async (req, res, next) => {
  try {
    const isJunior = req.user.role === 'user';
    const { id } = req.params;
    const course = await prisma.cycle.findUnique({
      where: { id },
      include: {
        enrollments: {
          include: { student: true, bookPayments: activeBookInclude, payments: paymentSummaryInclude },
          orderBy: { enrolledAt: 'asc' }
        }
      }
    });

    if (!course) {
      return res.status(404).json({ error: 'Course not found.' });
    }

    if (course.archivedAt && !isManager(req.user)) return res.status(404).json({ error: 'Course not found.' });

    const view = courseView(course, req.user);
    res.json({
      course: { id: course.id, name: course.name, branch: course.branch, courseFee: course.courseFee },
      enrollments: view.enrollments,
      stats: {
        totalEnrolled: view.totalEnrolled,
        totalExpectedRevenue: view.totalExpectedRevenue,
        totalCollectedRevenue: view.totalCollectedRevenue,
        totalRemainingBalance: view.totalRemainingBalance
      }
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Enroll a student into a course
// @route   POST /api/courses/:id/enrollments
// @access  Private (All authenticated users)
export const enrollStudentHandler = async (req, res, next) => {
  try {
    const isJunior = req.user.role === 'user';
    const { id } = req.params;
    let { studentId, amountPaid, customFee } = req.body;

    const course = await prisma.cycle.findUnique({
      where: { id },
      include: { parentCourse: { select: { archivedAt: true, isPrivate: true } } }
    });
    if (!course) return res.status(404).json({ error: 'Course not found.' });
    if (course.archivedAt || course.parentCourse.archivedAt)
      return res.status(409).json({ error: 'Restore the archived course before enrolling students.' });
    // Nobody adds students to a completed cycle: reopen it first.
    if (course.isFinished)
      return res.status(409).json({ error: 'This cycle is completed. Reopen it before adding students.' });
    // A student is enrolled once per cycle: say so before checking anything about payment.
    if (studentId) {
      const already = await prisma.enrollment.findUnique({
        where: { courseId_studentId: { courseId: id, studentId: String(studentId) } },
        include: { student: { select: { name: true } } }
      });
      if (already)
        return res.status(409).json({
          error: `${already.student.name} is already enrolled in this cycle${already.deletedAt ? ' (removed earlier; restore them instead)' : ''}.`
        });
    }
    await assertPrivateSeat(course);
    const terms = enrollmentTerms(req.body, course.courseFee);
    const metadata = paymentFields(req.body);
    if (!studentId && req.body.newStudent) {
      const input = req.body.newStudent;
      if (typeof input.name !== 'string' || !input.name.trim())
        return res.status(400).json({ error: 'Student full name is required.' });
      let created,
        status = 200;
      await createStudentHandler(
        { ...req, body: input },
        {
          status(code) {
            status = code;
            return this;
          },
          json(data) {
            created = data;
            return this;
          }
        },
        error => {
          throw error;
        }
      );
      if (status >= 400 || !created?.id)
        throw Object.assign(new Error(created?.error || 'Student could not be created.'), { status });
      studentId = created.id;
    }
    if (!studentId) {
      return res.status(400).json({ error: 'Student ID is required.' });
    }

    const student = await prisma.student.findUnique({ where: { id: studentId } });
    if (!student) {
      return res.status(404).json({ error: 'Student not found.' });
    }

    if (student.deletedAt)
      return res.status(isManager(req.user) ? 400 : 404).json({
        error: isManager(req.user) ? 'Restore the deleted student before enrolling them.' : 'Student not found.'
      });

    const existing = await prisma.enrollment.findUnique({
      where: {
        courseId_studentId: {
          courseId: id,
          studentId
        }
      }
    });

    if (existing) {
      return res.status(409).json({ error: `${student.name} is already enrolled in this cycle.` });
    }

    const parsedCustomFee = terms.customFee,
      parsedAmountPaid = terms.amountPaid,
      effectiveFee = parsedCustomFee ?? course.courseFee;
    const enrollment = await prisma.enrollment.create({
      data: {
        courseId: id,
        studentId,
        amountPaid: parsedAmountPaid,
        customFee: parsedCustomFee
      },
      include: {
        student: true
      }
    });

    await logAction(
      'ENROLL_STUDENT',
      `Enrolled ${student.name} in course ${course.name} (${course.branch})${isJunior ? '' : ` - Fee: ${effectiveFee} EGP, Paid: ${parsedAmountPaid} EGP`}`,
      req.user.username
    );

    await openingBalance(enrollment, course, student, req.user, paymentFields(req.body));
    const remainingBalance = Math.max(0, effectiveFee - enrollment.amountPaid);
    let status = 'UNPAID';
    if (effectiveFee === 0) status = 'EXEMPT';
    else if (enrollment.amountPaid >= effectiveFee) status = 'PAID';
    else if (enrollment.amountPaid > 0) status = 'PARTIAL';

    res.status(201).json({
      ...enrollment,
      effectiveFee,
      remainingBalance,
      status
    });
  } catch (error) {
    next(error);
  }
};
export const enrollStudent = atomic(enrollStudentHandler);

// @desc    Update enrollment payment or fee
// @route   PUT /api/courses/:id/enrollments/:enrollmentId
// @access  Private (Managers only)
export const updateEnrollment = atomic(async (req, res, next) => {
  try {
    if (req.user.role === 'user') {
      return res
        .status(403)
        .json({ error: 'Permission denied. Only managers can update tuition fees and payment records.' });
    }

    const { id, enrollmentId } = req.params;
    let { amountPaid, customFee } = req.body;

    const enrollment = await prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: { student: true, course: true }
    });

    if (!enrollment || enrollment.courseId !== id || (!isManager(req.user) && enrollment.student.deletedAt)) {
      return res.status(404).json({ error: 'Enrollment record not found for this course.' });
    }
    await assertMoneyUnlocked(req.user, { enrollmentIds: [enrollment.id] });

    const updateData = {};

    let parsedCustomFee = enrollment.customFee;
    if (customFee !== undefined) {
      if (customFee !== null && customFee !== '') {
        const parsed = numberValue(customFee);
        if (isNaN(parsed) || !isFinite(parsed) || parsed < 0) {
          return res.status(400).json({ error: 'Custom fee must be a finite non-negative number.' });
        }
        parsedCustomFee = parsed;
        updateData.customFee = parsed;
      } else {
        parsedCustomFee = null;
        updateData.customFee = null;
      }
    }

    if (amountPaid !== undefined)
      return res.status(400).json({
        error: 'Use payment history to record payments, refunds, or corrections. Payment totals cannot be overwritten.'
      });
    if (parsedCustomFee !== null) {
      moneyMinor(parsedCustomFee, 'Custom fee');
      if (parsedCustomFee > enrollment.course.courseFee)
        return res.status(400).json({ error: 'The custom fee cannot exceed the standard course fee.' });
    }
    assertWithinFee(enrollment.amountPaid, parsedCustomFee ?? enrollment.course.courseFee);

    const updated = await prisma.enrollment.update({
      where: { id: enrollmentId },
      data: updateData,
      include: { student: true }
    });

    const effectiveFee = updated.customFee !== null ? updated.customFee : enrollment.course.courseFee || 0;
    const remainingBalance = Math.max(0, effectiveFee - updated.amountPaid);
    let status = 'UNPAID';
    if (effectiveFee === 0) status = 'EXEMPT';
    else if (updated.amountPaid >= effectiveFee) status = 'PAID';
    else if (updated.amountPaid > 0) status = 'PARTIAL';

    await logAction(
      'UPDATE_ENROLLMENT',
      `Updated enrollment for ${enrollment.student.name} in ${enrollment.course.name} (${enrollment.course.branch}): Paid ${enrollment.amountPaid} -> ${updated.amountPaid} EGP, CustomFee: ${enrollment.customFee} -> ${updated.customFee}`,
      req.user.username
    );

    res.json({
      ...updated,
      effectiveFee,
      remainingBalance,
      status
    });
  } catch (error) {
    next(error);
  }
});

// @desc    Remove student enrollment from course
// @route   DELETE /api/courses/:id/enrollments/:enrollmentId
// @access  Private (All authenticated users)
export const removeEnrollmentHandler = async (req, res, next) => {
  try {
    // Users can add students to a cycle but never remove them.
    if (!isManager(req.user))
      return res.status(403).json({ error: 'Only admins and mods can remove a student from a cycle.' });
    if (req.body.confirm !== true) return res.status(400).json({ error: 'Confirm permanent enrollment removal.' });
    const enrollment = await prisma.enrollment.findFirst({
      where: { id: req.params.enrollmentId, courseId: req.params.id },
      include: { course: true, student: true }
    });
    if (!enrollment) return res.status(404).json({ error: 'Enrollment not found.' });
    await assertMoneyUnlocked(req.user, { enrollmentIds: [enrollment.id] });
    const retained = await permanentlyRemoveEnrollment(enrollment, req.user, req.body);
    await logAction(
      'PERMANENT_REMOVE_ENROLLMENT',
      `Removed ${enrollment.student.name} from ${enrollment.course.name}; ${req.body.mode || 'KEEP'}; tuition retained ${retained.tuitionRetained}, books retained ${retained.booksRetained} EGP.`,
      req.user.username
    );
    res.json({ message: 'Enrollment permanently removed. Income totals updated.', ...retained });
  } catch (error) {
    next(error);
  }
};
export const removeEnrollment = atomic(removeEnrollmentHandler);

export const restoreCourse = atomic(async (req, res, next) => {
  try {
    const existing = await prisma.cycle.findUnique({
      where: { id: req.params.id },
      include: { parentCourse: true }
    });
    if (!existing) return res.status(404).json({ error: 'Cycle not found.' });
    if (existing.parentCourse.archivedAt) return res.status(409).json({ error: 'Restore the parent course first.' });
    // A rejected cycle comes back only through admins and the main mod, and restoring it approves it.
    const rejected = existing.approvalStatus === 'REJECTED';
    if (rejected && !canSeePayroll(req.user))
      return res.status(403).json({ error: 'This cycle was rejected. Only the main mod or an admin can bring it back.' });
    const course = await prisma.cycle.update({
      where: { id: req.params.id },
      data: {
        archivedAt: null,
        archivedBy: null,
        ...(rejected ? { ...approvalFields(req.user), rejectionReason: null } : {})
      }
    });
    if (rejected) await announceCycleDecision(course, req.user, true);
    await logAction(
      rejected ? 'APPROVE_CYCLE' : 'RESTORE_COURSE',
      rejected ? `Restored and approved ${course.name}, which had been rejected.` : `Restored archived course ${course.name}.`,
      req.user.username
    );
    res.json(course);
  } catch (error) {
    next(error);
  }
});

// The main mod (or an admin) approves a cycle a branch mod created; from then on it is locked for branch mods.
export const approveCycle = atomic(async (req, res) => {
  const cycle = await prisma.cycle.findUnique({ where: { id: req.params.id } });
  if (!cycle) return res.status(404).json({ error: 'Cycle not found.' });
  if (cycle.approvalStatus !== 'PENDING')
    return res.status(409).json({ error: `This cycle was already ${cycle.approvalStatus.toLowerCase()}. Refresh the page.` });
  const claimed = await prisma.cycle.updateMany({
    where: { id: cycle.id, approvalStatus: 'PENDING' },
    data: approvalFields(req.user)
  });
  if (!claimed.count) return res.status(409).json({ error: 'Someone else already decided on this cycle. Refresh the page.' });
  await announceCycleDecision(cycle, req.user, true);
  await logAction('APPROVE_CYCLE', `Approved ${cycle.name} (${cycle.branch}); it is now locked for branch mods.`, req.user.username);
  res.json({ message: `${cycle.name} approved.` });
});

// Rejecting archives the cycle (its students and payments stay on record) and tells the branch mod why.
export const rejectCycle = atomic(async (req, res) => {
  const cycle = await prisma.cycle.findUnique({ where: { id: req.params.id } });
  if (!cycle) return res.status(404).json({ error: 'Cycle not found.' });
  if (cycle.approvalStatus !== 'PENDING')
    return res.status(409).json({ error: `This cycle was already ${cycle.approvalStatus.toLowerCase()}. Refresh the page.` });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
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
  if (!claimed.count) return res.status(409).json({ error: 'Someone else already decided on this cycle. Refresh the page.' });
  await announceCycleDecision(cycle, req.user, false, reason);
  await logAction(
    'REJECT_CYCLE',
    `Rejected ${cycle.name} (${cycle.branch}) and archived it${reason ? `: ${reason}` : ''}.`,
    req.user.username
  );
  res.json({ message: `${cycle.name} rejected and archived.` });
});

export const replaceInstructor = atomic(async (req, res, next) => {
  try {
    const { id, courseInstructorId } = req.params;
    const course = await prisma.cycle.findUnique({ where: { id } });
    const old = await prisma.courseInstructor.findFirst({
      where: { id: courseInstructorId, courseId: id },
      include: { instructor: true }
    });
    const replacement =
      typeof req.body.instructorId === 'string'
        ? await prisma.instructor.findUnique({ where: { id: req.body.instructorId } })
        : null;
    if (!course || !old || !replacement || replacement.archivedAt)
      return res.status(404).json({ error: 'Course, current assignment, or replacement instructor not found.' });
    if (course.archivedAt || course.isFinished)
      return res.status(409).json({ error: 'Reopen an unarchived course before changing its teaching team.' });
    if (old.closedAt)
      return res
        .status(409)
        .json({ error: `${old.instructor.name}'s hours are closed. Add another employee for the hours left.` });
    if (
      await prisma.courseInstructor.findUnique({
        where: { courseId_instructorId: { courseId: id, instructorId: replacement.id } }
      })
    )
      return res.status(400).json({ error: 'The replacement instructor is already assigned to this course.' });
    if (canSeePayroll(req.user)) {
      const rate = numberValue(req.body.hourlyRate, 'Hourly rate');
      await prisma.courseInstructor.delete({ where: { id: old.id } });
      const result = await prisma.courseInstructor.create({
        data: { courseId: id, instructorId: replacement.id, hourlyRate: rate },
        include: { instructor: true }
      });
      await rememberTeaching({ cycleId: id, instructorId: replacement.id, hourlyRate: rate });
      await logAction(
        'REPLACE_INSTRUCTOR',
        `Replaced ${old.instructor.name} with ${replacement.name} in ${course.name}. Retained completed payroll records.`,
        req.user.username
      );
      return res.json(result);
    }
    const duplicate = await prisma.pendingAssignment.findFirst({
      where: { courseId: id, replacedAssignmentId: old.id, type: 'REPLACE', status: 'PENDING' }
    });
    if (duplicate)
      return res.status(409).json({ error: 'A replacement request is already pending for this assignment.' });
    const pending = await prisma.pendingAssignment.create({
      data: {
        courseId: id,
        instructorId: replacement.id,
        replacedAssignmentId: old.id,
        replacedInstructorId: old.instructorId,
        type: 'REPLACE',
        submittedById: req.user.id
      }
    });
    const managers = await prisma.user.findMany({
      where: { ...{ OR: [{ role: 'admin' }, { role: 'mod', branchScope: null }] }, isActive: true, isBanned: false },
      select: { id: true }
    });
    if (managers.length)
      await prisma.notification.createMany({
        data: managers.map(user => ({
          userId: user.id,
          title: 'Instructor Replacement Request',
          message: `${req.user.username} requested replacing ${old.instructor.name} with ${replacement.name} in ${course.name}.`,
          type: 'ASSIGNMENT_REQUEST',
          relatedId: pending.id
        }))
      });
    await logAction(
      'REPLACE_INSTRUCTOR_PENDING',
      `Requested replacing ${old.instructor.name} with ${replacement.name} in ${course.name}.`,
      req.user.username
    );
    res.json({ message: 'Replacement requested. A manager must approve it and set the rate.', pending });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

export const bulkArchiveCourses = atomic(async (req, res, next) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || !ids.length)
      return res.status(400).json({ error: 'Select at least one cycle to archive.' });
    const now = new Date();
    const result = await prisma.cycle.updateMany({
      where: { id: { in: ids }, archivedAt: null },
      data: { archivedAt: now, archivedBy: req.user.username }
    });
    await logAction('BULK_ARCHIVE_CYCLES', `Archived ${result.count} cycles`, req.user.username);
    res.json({ message: `Successfully archived ${result.count} cycles.`, count: result.count });
  } catch (error) {
    next(error);
  }
});

// Overview figures for the Home page, computed in the database instead of loading every cycle.
export const getCyclesOverview = async (req, res, next) => {
  try {
    const manager = isManager(req.user);
    const visible = { archivedAt: null, parentCourse: { archivedAt: null }, ...cycleBranchWhere(req.user) };
    const [total, active, branchRows, recent, assigned, pendingCount, firstPending, unassigned] = await Promise.all([
      prisma.cycle.count({ where: visible }),
      prisma.cycle.count({ where: { ...visible, isFinished: false } }),
      prisma.cycle.groupBy({ by: ['branch'], where: visible, _count: { _all: true } }),
      prisma.cycle.findMany({
        where: visible,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: 5,
        select: {
          id: true,
          name: true,
          branch: true,
          totalHours: true,
          isOnline: true,
          isFinished: true,
          updatedAt: true,
          parentCourseId: true,
          parentCourse: { select: { isPrivate: true } },
          instructors: { select: { instructor: { select: { name: true } } } }
        }
      }),
      prisma.courseInstructor.findMany({
        where: { course: visible },
        distinct: ['instructorId'],
        select: { instructorId: true, instructor: { select: { name: true } } },
        orderBy: { instructorId: 'asc' }
      }),
      prisma.pendingAssignment.count({
        where: { status: 'PENDING', course: visible, ...(manager ? {} : { submittedById: req.user.id }) }
      }),
      prisma.pendingAssignment.findFirst({
        where: { status: 'PENDING', course: visible, ...(manager ? {} : { submittedById: req.user.id }) },
        orderBy: { createdAt: 'asc' },
        select: { id: true }
      }),
      prisma.cycle.count({ where: { ...visible, isFinished: false, instructors: { none: {} } } })
    ]);
    res.json({
      total,
      active,
      completed: total - active,
      instructorCount: assigned.length,
      instructorNames: assigned.slice(0, 3).map(a => a.instructor.name),
      branches: branchRows.map(r => [r.branch, r._count._all]).sort((a, b) => b[1] - a[1]),
      recent: recent.map(({ parentCourse, ...cycle }) => ({ ...cycle, isPrivate: Boolean(parentCourse?.isPrivate) })),
      pending: { count: pendingCount, firstId: firstPending?.id ?? null },
      unassigned
    });
  } catch (error) {
    next(error);
  }
};

// The Private sheet (admins and the main mod): like their old per-employee Excel sheets, one row per student, for
// one employee at a time, with the same filters as the cycle list. A cycle with two employees (hours closed early,
// replacement) appears on both sheets with each one's hours. Cycles with no employee are on the "unassigned" sheet.
const SHEET_LIMIT = 3000;
const UNASSIGNED = 'unassigned';
const mostCommon = values => {
  const counts = new Map();
  for (const v of values) if (v != null) counts.set(v, (counts.get(v) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? null;
};
export const getCyclesSheet = async (req, res) => {
  try {
    const q = { ...req.query, page: undefined, pageSize: undefined };
    if (q.parentCourseId) {
      const umbrella = await prisma.course.findUnique({ where: { id: String(q.parentCourseId) }, select: { isPrivate: true } });
      if (!umbrella?.isPrivate) return res.status(400).json({ error: 'The sheet view is for private cycles only.' });
    } else q.section = 'private';
    const { where } = await cycleFilters(req.user, q);
    const cycles = await prisma.cycle.findMany({
      where,
      take: SHEET_LIMIT,
      orderBy: [{ startDate: 'desc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        branch: true,
        cycleNumber: true,
        isOnline: true,
        startDate: true,
        endDate: true,
        totalHours: true,
        courseFee: true,
        isFinished: true,
        archivedAt: true,
        approvalStatus: true,
        parentCourse: { select: { name: true, bookPrice: true } },
        instructors: {
          select: { hourlyRate: true, hoursTaught: true, closedAt: true, instructor: { select: { id: true, name: true } } }
        },
        payrollEarnings: { select: { instructorId: true, amountMinor: true, batch: { select: { status: true } } } },
        enrollments: {
          where: { deletedAt: null, student: { deletedAt: null } },
          orderBy: { enrolledAt: 'asc' },
          select: {
            id: true,
            amountPaid: true,
            customFee: true,
            student: { select: { name: true, englishName: true, mobile: true } },
            bookPayments: activeBookInclude
          }
        }
      }
    });
    const sheets = new Map();
    const sheetOf = (id, name) => {
      if (!sheets.has(id)) sheets.set(id, { id, name, rates: [], students: 0, owed: 0, cycles: new Set(), salaryDue: new Set(), rows: [] });
      return sheets.get(id);
    };
    for (const cycle of cycles) {
      const teams = cycle.instructors.length
        ? cycle.instructors.map(ci => ({ sheet: sheetOf(ci.instructor.id, ci.instructor.name), ci }))
        : [{ sheet: sheetOf(UNASSIGNED, 'No employee yet'), ci: null }];
      const course = cycle.cycleNumber == null ? cycle.parentCourse.name : `${cycle.parentCourse.name} ${cycle.cycleNumber}`;
      for (const { sheet, ci } of teams) {
        sheet.cycles.add(cycle.id);
        if (ci?.hourlyRate != null) sheet.rates.push(Number(ci.hourlyRate));
        // The employee's salary for this cycle: running (null), hours to confirm, unpaid, processing or paid.
        const earning = ci && cycle.payrollEarnings.find(p => p.instructorId === ci.instructor.id);
        const pay = !ci
          ? null
          : earning
            ? earning.amountMinor <= 0n
              ? 'NONE'
              : earning.batch?.status === 'PAID'
                ? 'PAID'
                : earning.batch?.status === 'PROCESSING'
                  ? 'PROCESSING'
                  : 'UNPAID'
            : cycle.isFinished
              ? 'NO_HOURS'
              : null;
        if (['UNPAID', 'PROCESSING', 'NO_HOURS'].includes(pay)) sheet.salaryDue.add(cycle.id);
        cycle.enrollments.forEach((e, index) => {
          const fee = e.customFee ?? cycle.courseFee ?? 0,
            due = Math.max(0, fee - e.amountPaid);
          sheet.students++;
          sheet.owed += due;
          sheet.rows.push({
            enrollmentId: e.id,
            cycleId: cycle.id,
            cycleName: cycle.name,
            course,
            isOnline: cycle.isOnline,
            branch: cycle.branch,
            startDate: cycle.startDate,
            endDate: cycle.endDate,
            hours: ci?.hoursTaught ?? cycle.totalHours,
            hoursClosed: Boolean(ci?.closedAt),
            rate: ci?.hourlyRate ?? null,
            student: e.student.name,
            mobile: e.student.mobile,
            fee,
            paid: e.amountPaid,
            due,
            status: fee === 0 ? 'EXEMPT' : e.amountPaid >= fee ? 'PAID' : e.amountPaid > 0 ? 'PARTIAL' : 'UNPAID',
            books: cycle.parentCourse.bookPrice > 0 ? (e.bookPayments?.[0]?.status ?? 'UNPAID') : null,
            shared: cycle.enrollments.length > 1 ? { index, size: cycle.enrollments.length } : null,
            isFinished: cycle.isFinished,
            pay,
            archived: Boolean(cycle.archivedAt),
            approvalStatus: cycle.approvalStatus
          });
        });
        // A cycle with no students yet still shows, as an empty row.
        if (!cycle.enrollments.length)
          sheet.rows.push({
            enrollmentId: null,
            cycleId: cycle.id,
            cycleName: cycle.name,
            course,
            isOnline: cycle.isOnline,
            branch: cycle.branch,
            startDate: cycle.startDate,
            endDate: cycle.endDate,
            hours: ci?.hoursTaught ?? cycle.totalHours,
            hoursClosed: Boolean(ci?.closedAt),
            rate: ci?.hourlyRate ?? null,
            student: null,
            isFinished: cycle.isFinished,
            pay,
            archived: Boolean(cycle.archivedAt),
            approvalStatus: cycle.approvalStatus
          });
      }
    }
    const round = n => Math.round(n * 100) / 100;
    const employees = [...sheets.values()]
      .map(s => ({
        id: s.id,
        name: s.name,
        rate: mostCommon(s.rates),
        students: s.students,
        cycles: s.cycles.size,
        owed: round(s.owed),
        salaryDue: s.salaryDue.size
      }))
      // Busiest first: the most cycles, then the most students; cycles with no employee last.
      .sort(
        (a, b) =>
          (a.id === UNASSIGNED) - (b.id === UNASSIGNED) ||
          b.cycles - a.cycles ||
          b.students - a.students ||
          a.name.localeCompare(b.name, 'ar')
      );
    // "focus": a cycle just created; its employee's sheet opens so it can be seen at once.
    const focused = req.query.focus
      ? [...sheets.values()].find(s => s.rows.some(r => r.cycleId === String(req.query.focus)))
      : null;
    const chosen = focused || sheets.get(String(req.query.employeeId || '')) || sheets.get(employees[0]?.id);
    res.json({
      employees,
      employee: chosen ? employees.find(e => e.id === chosen.id) : null,
      rows: chosen?.rows || [],
      truncated: cycles.length === SHEET_LIMIT
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
};
