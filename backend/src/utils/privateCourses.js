import prisma from '../db/prisma.js';
import { PRIVATE_SEAT_LIMIT } from './privateSeat.js';

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
// Cycle levels are entered by the mod: any whole number from 1 up.
export const LEVEL_MAX = 2147483647;
export function parseLevel(value) {
  const level = Number(value);
  if (!['number', 'string'].includes(typeof value) || !Number.isInteger(level) || level < 1 || level > LEVEL_MAX)
    fail('Level must be a whole number from 1 up.');
  return level;
}
// Exam umbrellas, in Group or Private, may run cycles without a level: just "IELTS - November 2026".
export const NUMBERLESS_UMBRELLAS = ['IELTS', 'CEPT', 'TOEFL', 'TOEFEL', 'PTE'];
export const allowsNoLevel = umbrella =>
  NUMBERLESS_UMBRELLAS.includes(
    String(umbrella?.name ?? umbrella ?? '')
      .toUpperCase()
      .replace(/[^A-Z]/g, '')
  );
// The level for a cycle of this umbrella: a whole number, or null when the umbrella allows none and none is given.
export function levelFor(umbrella, value) {
  if ((value === null || value === undefined || String(value).trim() === '') && allowsNoLevel(umbrella)) return null;
  return parseLevel(value);
}
export const startMonthLabel = date =>
  new Date(date).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
// "KET 1 - November 2026", and "KET 1 - November 2026 (2)" for the second one in the same branch and month.
export const cycleName = (prefix, level, startDate, sequence = 1) =>
  `${prefix}${level == null ? '' : ` ${level}`} - ${startMonthLabel(startDate)}${sequence > 1 ? ` (${sequence})` : ''}`;

// The lowest free "(n)" for this umbrella, branch, level and start month.
export async function nextSequence({ numberingKey, branch, level, startDate, exceptId }) {
  const start = new Date(startDate);
  const from = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1)),
    to = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
  const used = new Set(
    (
      await prisma.cycle.findMany({
        where: {
          numberingKey,
          branch,
          cycleNumber: level,
          startDate: { gte: from, lt: to },
          ...(exceptId ? { id: { not: exceptId } } : {})
        },
        select: { sequence: true }
      })
    ).map(c => c.sequence)
  );
  let sequence = 1;
  while (used.has(sequence)) sequence++;
  return sequence;
}
// Name and sequence for a cycle, ready to save.
export async function namedCycle({ prefix, numberingKey, branch, level, startDate, exceptId }) {
  const sequence = await nextSequence({ numberingKey, branch, level, startDate, exceptId });
  return { sequence, name: cycleName(prefix, level, startDate, sequence) };
}

// Umbrellas list the branches allowed to run their cycles.
export const umbrellaBranches = course =>
  String(course?.branches || '')
    .split(',')
    .map(b => b.trim())
    .filter(Boolean);
export function assertUmbrellaBranch(course, branch) {
  if (!umbrellaBranches(course).includes(branch))
    fail(
      `${course.name} is not open for ${branch}. The main mod can open it for that branch on the umbrella card.`,
      409
    );
}

export async function assertPrivateSeat(course) {
  if (
    course.parentCourse?.isPrivate &&
    (await prisma.enrollment.count({ where: { courseId: course.id } })) >= PRIVATE_SEAT_LIMIT
  )
    throw Object.assign(new Error(`This private cycle has reached the maximum of ${PRIVATE_SEAT_LIMIT} students.`), {
      status: 409
    });
}

// Book prices come from the cycle's umbrella.
export const cycleBookPrice = cycle => cycle.parentCourse?.bookPrice || 0;

export const privateLabel = (name, isPrivate, isOnline = false) => {
  const tags = [isPrivate && 'Private', isOnline && 'Online'].filter(Boolean);
  return tags.length ? `${name} (${tags.join(', ')})` : name;
};

// Linking a new cycle as the next level of an earlier one: same umbrella and same branch.
// Returns the link fields to save; a cycle without a previous level starts its own chain.
export async function levelLink({ previousCycleId, numberingKey, branch, id, startDate }) {
  if (!previousCycleId) return { previousCycleId: null, chainId: id, chainStart: startDate };
  if (typeof previousCycleId !== 'string') fail('Choose the cycle this level follows.');
  const previous = await prisma.cycle.findUnique({
    where: { id: previousCycleId },
    select: {
      id: true,
      numberingKey: true,
      branch: true,
      chainId: true,
      chainStart: true,
      startDate: true,
      archivedAt: true
    }
  });
  if (!previous) fail('The cycle this level follows no longer exists.', 404);
  if (previous.numberingKey !== numberingKey || previous.branch !== branch)
    fail('A next level must be in the same umbrella and branch as the cycle it follows.', 409);
  if (previous.startDate && startDate && new Date(startDate) < previous.startDate)
    fail('A next level cannot start before the level it follows.');
  return {
    previousCycleId: previous.id,
    chainId: previous.chainId || previous.id,
    chainStart: previous.chainStart || previous.startDate
  };
}
