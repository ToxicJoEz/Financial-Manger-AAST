import prisma from '../db/prisma.js';

// When an employee is put on a cycle, they get the INSTRUCTOR role and the cycle's umbrella course goes on the
// list of courses they teach.
// The rate used on that cycle becomes their usual rate for the course, unless they already have one (an existing
// rate is kept: it is what was suggested, and the main mod sets it in the employee's details).
// hourlyRate is in EGP, like every other read and write through the app's database client.
export async function rememberTeaching({ cycleId, instructorId, hourlyRate }, db = prisma) {
  if (!cycleId || !instructorId) return;
  // Being put on a cycle makes the employee an instructor.
  const employee = await db.instructor.findUnique({ where: { id: instructorId }, select: { roles: true } });
  const roles = String(employee?.roles || '').split(',').filter(Boolean);
  if (employee && !roles.includes('INSTRUCTOR'))
    await db.instructor.update({ where: { id: instructorId }, data: { roles: [...roles, 'INSTRUCTOR'].join(',') } });
  const cycle = await db.cycle.findUnique({ where: { id: cycleId }, select: { parentCourseId: true } });
  if (!cycle) return;
  const rate = hourlyRate == null || !Number.isFinite(Number(hourlyRate)) ? null : Number(hourlyRate);
  const key = { instructorId_courseId: { instructorId, courseId: cycle.parentCourseId } };
  const existing = await db.instructorCourseRate.findUnique({ where: key, select: { hourlyRate: true } });
  if (!existing) await db.instructorCourseRate.create({ data: { instructorId, courseId: cycle.parentCourseId, hourlyRate: rate } });
  else if (existing.hourlyRate == null && rate != null) await db.instructorCourseRate.update({ where: key, data: { hourlyRate: rate } });
}
