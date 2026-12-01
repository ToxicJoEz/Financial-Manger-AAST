import prisma, { atomic } from '../db/prisma.js';
import { recordCause } from '../utils/auditContext.js';
import { logAction } from '../utils/logger.js';
import { canSeePayroll } from '../utils/access.js';

// One final test per cycle. The instructor sets its maximum score and enters each student's score (or absent, with
// an optional note) at any time, then submits the results, which locks them for instructors. Admins and the main
// mod can change everything at any time and can unlock the results for the instructor. Everyone who can see the
// cycle sees the results. Every change is recorded in the activity log.
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const conflict = error => error?.code === 'P2034' || /could not serialize|write conflict|deadlock/i.test(String(error?.message || ''));
const send = (res, error, fallback) => {
  if (conflict(error)) throw error; // run again by atomic()
  if (!error.status) recordCause(error);
  res.status(error.status || 500).json({ error: error.status ? error.message : fallback });
};
const round2 = n => Math.round(n * 100) / 100;

function readMax(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const max = Number(value);
  if (!Number.isFinite(max) || max <= 0 || max > 1000) throw fail('Enter a maximum score between 1 and 1000.');
  return round2(max);
}
function readScores(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 500) throw fail('Send the scores as a list.');
  return value.map(item => {
    const studentId = String(item?.studentId || '');
    if (!studentId) throw fail('Each score needs a student.');
    const absent = Boolean(item.absent);
    let score = item.score === undefined || item.score === null || item.score === '' ? null : Number(item.score);
    if (score !== null && (!Number.isFinite(score) || score < 0)) throw fail('Scores are numbers of 0 or more.');
    if (score !== null) score = round2(score);
    const note = item.note === undefined ? undefined : String(item.note ?? '').trim().slice(0, 500) || null;
    return { studentId, score: absent ? null : score, absent, note };
  });
}

// The test and its scores, as everyone sees them; who entered them only for admins and the main mod.
async function testState(cycleId, { manager }) {
  const [test, students, scores] = await Promise.all([
    prisma.finalTest.findUnique({ where: { courseId: cycleId } }),
    prisma.enrollment.findMany({ where: { courseId: cycleId, deletedAt: null }, orderBy: { student: { name: 'asc' } }, select: { student: { select: { id: true, name: true, englishName: true } } } }).then(r => r.map(e => e.student)),
    prisma.finalTestScore.findMany({ where: { courseId: cycleId } })
  ]);
  const missing = [...new Set(scores.map(s => s.studentId))].filter(id => !students.some(s => s.id === id));
  const former = missing.length ? await prisma.student.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, englishName: true } }) : [];
  return {
    test: { maxScore: test?.maxScore ?? null, submittedAt: test?.submittedAt ?? null, ...(manager ? { submittedBy: test?.submittedBy ?? null } : {}) },
    students: [...students, ...former.map(s => ({ ...s, left: true }))],
    scores: scores.map(s => ({ studentId: s.studentId, score: s.score, absent: s.absent, note: s.note, updatedAt: s.updatedAt, ...(manager ? { enteredBy: s.enteredBy, updatedBy: s.updatedBy } : {}) }))
  };
}

// Saves the maximum score and any scores sent. Scores must fit the maximum; a score cleared with no note and not
// absent removes that student's result.
async function saveTest(cycleId, body, username, { anyStudent }) {
  const maxScore = readMax(body.maxScore);
  const entries = readScores(body.scores);
  const test = await prisma.finalTest.findUnique({ where: { courseId: cycleId } });
  const max = maxScore === undefined ? test?.maxScore ?? null : maxScore;
  if (maxScore !== undefined) {
    const highest = await prisma.finalTestScore.findFirst({ where: { courseId: cycleId, score: { not: null } }, orderBy: { score: 'desc' }, select: { score: true } });
    if (highest && (max === null || highest.score > max)) throw fail(`A student already has ${highest.score}; the maximum cannot be lower than that.`);
    await prisma.finalTest.upsert({ where: { courseId: cycleId }, create: { courseId: cycleId, maxScore: max, updatedBy: username }, update: { maxScore: max, updatedBy: username } });
  }
  for (const entry of entries) {
    const enrolled = await prisma.enrollment.findFirst({ where: { courseId: cycleId, studentId: entry.studentId, ...(anyStudent ? {} : { deletedAt: null }) }, select: { id: true } });
    if (!enrolled) throw fail('This student is not in this course.');
    if (entry.score !== null && max === null) throw fail('Set the maximum score first.');
    if (entry.score !== null && entry.score > max) throw fail(`Scores can be at most ${max}.`);
    const key = { courseId_studentId: { courseId: cycleId, studentId: entry.studentId } };
    const existing = await prisma.finalTestScore.findUnique({ where: key });
    const note = entry.note === undefined ? existing?.note ?? null : entry.note;
    if (entry.score === null && !entry.absent && !note) {
      if (existing) await prisma.finalTestScore.delete({ where: key });
      continue;
    }
    const data = { score: entry.score, absent: entry.absent, note };
    if (existing) await prisma.finalTestScore.update({ where: key, data: { ...data, updatedBy: username } });
    else await prisma.finalTestScore.create({ data: { courseId: cycleId, studentId: entry.studentId, ...data, enteredBy: username } });
  }
}

// ---- Instructors (My courses) ----

async function instructorCycle(req) {
  const link = await prisma.courseInstructor.findFirst({ where: { courseId: req.params.id, instructorId: req.employee.id }, select: { closedAt: true } });
  const cycle = link && (await prisma.cycle.findFirst({ where: { id: req.params.id, archivedAt: null, approvalStatus: { not: 'REJECTED' } }, select: { id: true, name: true } }));
  if (!cycle) throw fail('This course is not one of yours.', 404);
  return { cycle, closed: Boolean(link.closedAt) };
}

export const getMyTest = async (req, res) => {
  try {
    const { cycle, closed } = await instructorCycle(req);
    const state = await testState(cycle.id, { manager: false });
    // Editable until submitted; read-only for an instructor whose part of the course ended (hours closed).
    res.json({ ...state, canEdit: !closed && !state.test.submittedAt, closed });
  } catch (error) {
    send(res, error, 'The final test could not be loaded.');
  }
};

export const saveMyTest = atomic(async (req, res) => {
  try {
    const { cycle, closed } = await instructorCycle(req);
    if (closed) throw fail('Your part of this course has ended, so you can no longer change its final test.', 403);
    const test = await prisma.finalTest.findUnique({ where: { courseId: cycle.id } });
    if (test?.submittedAt) throw fail('The results were submitted and are locked. Ask the main mod to change them.', 409);
    await saveTest(cycle.id, req.body, req.user.username, { anyStudent: false });
    const state = await testState(cycle.id, { manager: false });
    res.json({ ...state, canEdit: true, closed: false });
  } catch (error) {
    send(res, error, 'The final test could not be saved.');
  }
});

export const submitMyTest = atomic(async (req, res) => {
  try {
    const { cycle, closed } = await instructorCycle(req);
    if (closed) throw fail('Your part of this course has ended, so you can no longer submit its final test.', 403);
    const state = await testState(cycle.id, { manager: false });
    if (state.test.submittedAt) throw fail('The results were already submitted.', 409);
    if (state.test.maxScore == null) throw fail('Set the maximum score first.');
    const done = new Set(state.scores.filter(s => s.absent || s.score !== null).map(s => s.studentId));
    const left = state.students.filter(s => !s.left && !done.has(s.id));
    if (left.length) throw fail(`Enter a score or mark absent for every student first (${left.length} left).`);
    await prisma.finalTest.update({ where: { courseId: cycle.id }, data: { submittedAt: new Date(), submittedBy: req.user.username } });
    await logAction('SUBMIT_TEST_RESULTS', `Submitted the final test results of ${cycle.name}`, req.user.username);
    res.json({ ...(await testState(cycle.id, { manager: false })), canEdit: false, closed: false });
  } catch (error) {
    send(res, error, 'The results could not be submitted.');
  }
});

// ---- Everyone who can see the cycle; admins and the main mod change it ----

export const getCycleTest = async (req, res) => {
  try {
    const cycle = await prisma.cycle.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!cycle) throw fail('Cycle not found.', 404);
    const manager = canSeePayroll(req.user);
    res.json({ ...(await testState(cycle.id, { manager })), canEdit: manager });
  } catch (error) {
    send(res, error, 'The final test could not be loaded.');
  }
};

export const saveCycleTest = atomic(async (req, res) => {
  try {
    const cycle = await prisma.cycle.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!cycle) throw fail('Cycle not found.', 404);
    await saveTest(cycle.id, req.body, req.user.username, { anyStudent: true });
    res.json({ ...(await testState(cycle.id, { manager: true })), canEdit: true });
  } catch (error) {
    send(res, error, 'The final test could not be saved.');
  }
});

// Lets the instructor change the results again after they submitted them.
export const reopenCycleTest = atomic(async (req, res) => {
  try {
    const cycle = await prisma.cycle.findUnique({ where: { id: req.params.id }, select: { id: true, name: true } });
    const test = cycle && (await prisma.finalTest.findUnique({ where: { courseId: cycle.id } }));
    if (!test?.submittedAt) throw fail('These results are not submitted.', 400);
    await prisma.finalTest.update({ where: { courseId: cycle.id }, data: { submittedAt: null, submittedBy: null, updatedBy: req.user.username } });
    await logAction('REOPEN_TEST_RESULTS', `Unlocked the final test results of ${cycle.name} for the instructor`, req.user.username);
    res.json({ ...(await testState(cycle.id, { manager: true })), canEdit: true });
  } catch (error) {
    send(res, error, 'The results could not be unlocked.');
  }
});
