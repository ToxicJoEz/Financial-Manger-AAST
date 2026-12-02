import bcrypt from 'bcryptjs';
import prisma, { atomic } from '../db/prisma.js';
import { recordCause } from '../utils/auditContext.js';
import { logAction } from '../utils/logger.js';
import { canSeePayroll } from '../utils/access.js';

// Attendance is taken once a day per student and cycle (Cairo date). Instructors mark today only and can change a
// mark (and its note) for 2 hours after first marking it; admins and the main mod can mark or correct any day.
export const EDIT_WINDOW_MS = 2 * 60 * 60 * 1000;
export const cairoDay = (date = new Date()) => date.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const editableUntil = record => new Date(new Date(record.createdAt).getTime() + EDIT_WINDOW_MS);
const view = record => ({
  id: record.id,
  studentId: record.studentId,
  day: record.day,
  present: record.present,
  note: record.note,
  markedBy: record.markedBy,
  instructorId: record.instructorId,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
  editableUntil: editableUntil(record)
});
const mineView = (record, employeeId) => {
  const { markedBy, instructorId, ...rest } = view(record);
  return { ...rest, mine: instructorId === employeeId };
};
const readNote = value => {
  if (value === undefined) return undefined;
  const note = String(value ?? '').trim();
  if (note.length > 500) throw fail('Keep the note under 500 characters.');
  return note || null;
};
const send = (res, error, fallback) => {
  // A transaction cancelled by a simultaneous change is passed up so the request is run again (see atomic()).
  if (error?.code === 'P2034' || /could not serialize|write conflict|deadlock/i.test(String(error?.message || ''))) throw error;
  if (!error.status) recordCause(error);
  res.status(error.status || 500).json({ error: error.status ? error.message : fallback });
};
const cycleSelect = {
  id: true, name: true, branch: true, startDate: true, endDate: true, classStartTime: true, classEndTime: true, venue: true, isOnline: true,
  details: true, totalHours: true, isFinished: true,
  parentCourse: { select: { id: true, name: true, isPrivate: true } }
};
// The students in a cycle right now (removed enrollments are left out).
const studentsOf = cycleId =>
  prisma.enrollment.findMany({
    where: { courseId: cycleId, deletedAt: null },
    orderBy: { student: { name: 'asc' } },
    select: { student: { select: { id: true, name: true, englishName: true, mobile: true } } }
  }).then(rows => rows.map(r => r.student));

// ---- Instructors: My courses ----

// Instructor accounts only, linked to an active (not archived) employee.
export const instructorOnly = async (req, res, next) => {
  if (req.user?.role !== 'instructor' || !req.user.instructorId)
    return res.status(403).json({ error: 'My courses is for instructor accounts.' });
  const employee = await prisma.instructor.findUnique({ where: { id: req.user.instructorId }, select: { id: true, name: true, archivedAt: true } });
  if (!employee || employee.archivedAt) return res.status(403).json({ error: 'Your instructor access is closed. Ask the main mod.' });
  req.employee = employee;
  next();
};
// The instructor's cycle, with closedAt when their hours were closed early (their part ended: read-only for them).
const myCycle = async (req, cycleId) => {
  const link = await prisma.courseInstructor.findFirst({ where: { courseId: cycleId, instructorId: req.employee.id }, select: { createdAt: true, closedAt: true } });
  const cycle = link && (await prisma.cycle.findFirst({ where: { id: cycleId, archivedAt: null, approvalStatus: { not: 'REJECTED' } }, select: cycleSelect }));
  if (!cycle) throw fail('This course is not one of yours.', 404);
  return { cycle: { ...cycle, closedAt: link.closedAt }, assignedAt: link.createdAt };
};

export const getMyCourses = async (req, res) => {
  try {
    const today = cairoDay();
    const cycles = await prisma.cycle.findMany({
      where: { archivedAt: null, approvalStatus: { not: 'REJECTED' }, instructors: { some: { instructorId: req.employee.id } } },
      orderBy: [{ startDate: 'desc' }, { name: 'asc' }],
      select: {
        ...cycleSelect,
        _count: { select: { enrollments: { where: { deletedAt: null } } } },
        attendance: { where: { day: today }, select: { id: true } },
        instructors: { where: { instructorId: req.employee.id }, select: { closedAt: true } }
      }
    });
    // A course whose hours were closed for this instructor counts as completed for them ("your part ended").
    const shape = ({ _count, attendance, instructors, ...c }) => ({ ...c, closedAt: instructors[0]?.closedAt || null, students: _count.enrollments, markedToday: instructors[0]?.closedAt ? 0 : attendance.length });
    const all = cycles.map(shape);
    res.json({
      employee: { name: req.employee.name },
      today,
      active: all.filter(c => !c.isFinished && !c.closedAt),
      completed: all.filter(c => c.isFinished || c.closedAt)
    });
  } catch (error) {
    send(res, error, 'Your courses could not be loaded.');
  }
};

export const getMyCourse = async (req, res) => {
  try {
    const { cycle, assignedAt } = await myCycle(req, req.params.id);
    // After their part ended, an instructor sees only their own period: from the assignment day through the closing day.
    const period = cycle.closedAt ? { gte: cairoDay(assignedAt), lte: cairoDay(cycle.closedAt) } : null;
    const [students, records] = await Promise.all([
      studentsOf(cycle.id),
      prisma.attendance.findMany({ where: { courseId: cycle.id, ...(period ? { day: period } : {}) }, orderBy: [{ day: 'desc' }] })
    ]);
    res.json({ cycle, students, today: cairoDay(), now: new Date(), editWindowMinutes: EDIT_WINDOW_MS / 60000, records: records.map(r => mineView(r, req.employee.id)) });
  } catch (error) {
    send(res, error, 'This course could not be loaded.');
  }
};

// Marks a student present or absent for today, or changes the mark or note within 2 hours of the first mark.
// present: null removes the mark (and its 2-hour window) so the student can be marked later. Only the
// instructor who made a mark can change it; admins and the main mod can change any.
export const markMyAttendance = atomic(async (req, res) => {
  try {
    const { cycle } = await myCycle(req, req.params.id);
    if (cycle.isFinished) throw fail('This course has finished; its attendance can no longer be taken.');
    if (cycle.closedAt) throw fail('Your part of this course has ended, so you can no longer take or change its attendance.', 403);
    const { studentId } = req.body;
    const present = req.body.present === undefined || req.body.present === null ? undefined : Boolean(req.body.present);
    const removing = req.body.present === null;
    const note = readNote(req.body.note);
    const enrolled = await prisma.enrollment.findFirst({ where: { courseId: cycle.id, studentId: String(studentId || ''), deletedAt: null }, select: { id: true } });
    if (!enrolled) throw fail('This student is not in this course.');
    const day = cairoDay();
    const key = { courseId_studentId_day: { courseId: cycle.id, studentId, day } };
    const existing = await prisma.attendance.findUnique({ where: key });
    let record;
    if (existing && existing.instructorId !== req.employee.id)
      throw fail('Another instructor already marked this student today. Only they, the main mod or admins can change it.', 403);
    if (existing && Date.now() > editableUntil(existing).getTime())
      throw fail('This mark is locked: it can only be changed within 2 hours of marking it. Ask the main mod to correct it.', 409);
    if (removing) {
      if (existing) await prisma.attendance.delete({ where: key });
      return res.json({ cleared: true, studentId, day });
    }
    const changes = { ...(present === undefined ? {} : { present }), ...(note === undefined ? {} : { note }), updatedBy: req.user.username };
    if (!existing) {
      if (present === undefined) throw fail('Mark the student present or absent first.');
      // Insert unless the mark already exists (never an error, so the transaction stays usable). If two first marks
      // for the same student arrived together (a double tap, or a retry), the other one won: when it was this
      // instructor's, this one changes it; otherwise it belongs to another instructor.
      const { count } = await prisma.attendance.createMany({ data: [{ courseId: cycle.id, studentId, day, present, note: note ?? null, instructorId: req.employee.id, markedBy: req.user.username }], skipDuplicates: true });
      if (count) record = await prisma.attendance.findUnique({ where: key });
      else {
        const won = await prisma.attendance.findUnique({ where: key });
        if (!won || won.instructorId !== req.employee.id)
          throw fail('Another instructor already marked this student today. Only they, the main mod or admins can change it.', 403);
        record = await prisma.attendance.update({ where: key, data: changes });
      }
    } else {
      record = await prisma.attendance.update({ where: key, data: changes });
    }
    res.json(mineView(record, req.employee.id));
  } catch (error) {
    send(res, error, 'The attendance could not be saved.');
  }
});

// ---- A cycle's attendance: everyone who can see the cycle; only admins and the main mod change it, any day ----

export const getCycleAttendance = async (req, res) => {
  try {
    const cycle = await prisma.cycle.findUnique({
      where: { id: req.params.id },
      select: { ...cycleSelect, instructors: { select: { instructor: { select: { id: true, name: true } } } } }
    });
    if (!cycle) throw fail('Cycle not found.', 404);
    const [students, records] = await Promise.all([studentsOf(cycle.id), prisma.attendance.findMany({ where: { courseId: cycle.id }, orderBy: { day: 'asc' } })]);
    // Students who left the cycle but have attendance still show, so past days stay complete.
    const missing = [...new Set(records.map(r => r.studentId))].filter(id => !students.some(s => s.id === id));
    const former = missing.length ? await prisma.student.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, englishName: true, mobile: true } }) : [];
    const instructorNames = Object.fromEntries(cycle.instructors.map(i => [i.instructor.id, i.instructor.name]));
    res.json({
      cycle,
      canEdit: canSeePayroll(req.user),
      today: cairoDay(),
      students: [...students, ...former.map(s => ({ ...s, left: true }))],
      days: [...new Set(records.map(r => r.day))].sort(),
      // Who marked is shown to admins and the main mod only.
      records: records.map(r => (canSeePayroll(req.user) ? { ...view(r), instructorName: instructorNames[r.instructorId] || null } : (({ markedBy, instructorId, ...rest }) => rest)(view(r))))
    });
  } catch (error) {
    send(res, error, 'The attendance could not be loaded.');
  }
};

// Sets (or clears, with present: null) one student's mark on any day, with an optional note. No time limit.
export const setCycleAttendance = atomic(async (req, res) => {
  try {
    const { studentId, day } = req.body;
    if (!DAY.test(String(day || '')) || Number.isNaN(new Date(day + 'T00:00:00Z').getTime())) throw fail('Choose a valid day.');
    if (day > cairoDay()) throw fail('Attendance cannot be taken for a future day.');
    const cycle = await prisma.cycle.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!cycle) throw fail('Cycle not found.', 404);
    const known = await prisma.enrollment.findFirst({ where: { courseId: cycle.id, studentId: String(studentId || '') }, select: { id: true } });
    if (!known) throw fail('This student is not in this cycle.');
    const key = { courseId_studentId_day: { courseId: cycle.id, studentId, day } };
    const note = readNote(req.body.note);
    if (req.body.present === null) {
      await prisma.attendance.deleteMany({ where: { courseId: cycle.id, studentId, day } });
      return res.json({ cleared: true });
    }
    const present = req.body.present === undefined ? undefined : Boolean(req.body.present);
    const existing = await prisma.attendance.findUnique({ where: key });
    if (!existing && present === undefined) throw fail('Mark the student present or absent first.');
    const changes = { ...(present === undefined ? {} : { present }), ...(note === undefined ? {} : { note }), updatedBy: req.user.username };
    let record;
    if (existing) record = await prisma.attendance.update({ where: key, data: changes });
    else {
      // Insert unless someone marked the same student and day at the same moment; then change that mark instead.
      const { count } = await prisma.attendance.createMany({ data: [{ courseId: cycle.id, studentId, day, present, note: note ?? null, markedBy: req.user.username }], skipDuplicates: true });
      record = count ? await prisma.attendance.findUnique({ where: key }) : await prisma.attendance.update({ where: key, data: changes });
    }
    res.json(view(record));
  } catch (error) {
    send(res, error, 'The attendance could not be saved.');
  }
});

// ---- Admins and the main mod: an employee's instructor account and attendance sheets ----

const USERNAME = /^[A-Za-z0-9._@-]{3,40}$/;
const accountOf = instructorId =>
  prisma.user.findUnique({ where: { instructorId }, select: { id: true, username: true, isActive: true, lastLogin: true, createdAt: true } });

export const getEmployeeAccount = async (req, res) => {
  try {
    res.json({ account: await accountOf(req.params.id) });
  } catch (error) {
    send(res, error, 'The account could not be loaded.');
  }
};

export const createEmployeeAccount = atomic(async (req, res) => {
  try {
    const employee = await prisma.instructor.findUnique({ where: { id: req.params.id }, select: { id: true, name: true, roles: true, archivedAt: true } });
    if (!employee) throw fail('Employee not found.', 404);
    if (employee.archivedAt) throw fail('Restore this employee before giving them an account.');
    if (await accountOf(employee.id)) throw fail('This employee already has an account.', 409);
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    if (!USERNAME.test(username)) throw fail('Usernames are 3–40 letters, numbers, dots, dashes, @ or underscores, with no spaces.');
    if (password.length < 8) throw fail('Use a password of at least 8 characters.');
    const taken = await prisma.user.findFirst({ where: { username: { equals: username, mode: 'insensitive' } }, select: { username: true } });
    if (taken) throw fail(`Username is already taken (${taken.username}). Usernames ignore upper and lower case.`, 409);
    const [firstName, ...rest] = employee.name.split(/\s+/);
    const user = await prisma.user.create({
      data: { username, password: await bcrypt.hash(password, 10), role: 'instructor', instructorId: employee.id, firstName: firstName.slice(0, 60), lastName: rest.join(' ').slice(0, 60) || null },
      select: { id: true, username: true, isActive: true, lastLogin: true, createdAt: true }
    });
    // Anyone with an instructor account is an instructor.
    const roles = String(employee.roles || '').split(',').filter(Boolean);
    if (!roles.includes('INSTRUCTOR')) await prisma.instructor.update({ where: { id: employee.id }, data: { roles: [...roles, 'INSTRUCTOR'].join(',') } });
    await logAction('INSTRUCTOR_ACCOUNT_CREATED', `Created instructor account ${username} for ${employee.name}`, req.user.username, username);
    res.status(201).json({ account: user });
  } catch (error) {
    send(res, error, 'The account could not be created.');
  }
});

export const resetEmployeePassword = atomic(async (req, res) => {
  try {
    const account = await accountOf(req.params.id);
    if (!account) throw fail('This employee has no account.', 404);
    const password = String(req.body.password || '');
    if (password.length < 8) throw fail('Use a password of at least 8 characters.');
    await prisma.user.update({ where: { id: account.id }, data: { password: await bcrypt.hash(password, 10) } });
    res.json({ ok: true });
  } catch (error) {
    send(res, error, 'The password could not be changed.');
  }
});

export const removeEmployeeAccount = atomic(async (req, res) => {
  try {
    const account = await accountOf(req.params.id);
    if (!account) throw fail('This employee has no account.', 404);
    await prisma.user.delete({ where: { id: account.id } });
    res.json({ ok: true });
  } catch (error) {
    send(res, error, 'The account could not be removed.');
  }
});

// Attendance sheets for every cycle the employee teaches or taught, newest first: the students, the days taken and
// each mark (with who took it).
export const getEmployeeAttendance = async (req, res) => {
  try {
    const cycles = await prisma.cycle.findMany({
      where: { archivedAt: null, OR: [{ instructors: { some: { instructorId: req.params.id } } }, { attendance: { some: { instructorId: req.params.id } } }] },
      orderBy: [{ isFinished: 'asc' }, { startDate: 'desc' }],
      select: { ...cycleSelect, attendance: { orderBy: { day: 'asc' } }, enrollments: { where: { deletedAt: null }, orderBy: { student: { name: 'asc' } }, select: { student: { select: { id: true, name: true, englishName: true } } } } }
    });
    const sheets = await Promise.all(cycles.map(async ({ attendance, enrollments, ...cycle }) => {
      const students = enrollments.map(e => e.student);
      const missing = [...new Set(attendance.map(r => r.studentId))].filter(id => !students.some(s => s.id === id));
      const former = missing.length ? await prisma.student.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, englishName: true } }) : [];
      return { cycle, students: [...students, ...former.map(s => ({ ...s, left: true }))], days: [...new Set(attendance.map(r => r.day))].sort(), records: attendance.map(view) };
    }));
    res.json({ today: cairoDay(), sheets });
  } catch (error) {
    send(res, error, 'The attendance sheets could not be loaded.');
  }
};
