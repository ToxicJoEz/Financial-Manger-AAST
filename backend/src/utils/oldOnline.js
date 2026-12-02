import prisma from '../db/prisma.js';
import { namedCycle } from './privateCourses.js';

// Online used to be a branch. Courses left under it are archived as "Online - old" (ONLINE-OLD): everyone who sees the
// archive can read them, only admins change them, and an admin can move them to a real branch.
export const isOldOnline = branch => String(branch || '').startsWith('ONLINE-OLD');
export const RETIRED_BY = 'online-branch-retired';
export const OLD_ONLINE_MESSAGE =
  'This course is from the old Online branch. Only an admin can change it or move it to a branch.';
export const mayChangeOldOnline = user => user?.role === 'admin';

export async function assertOldOnline(user, cycleIds) {
  if (mayChangeOldOnline(user) || !Array.isArray(cycleIds) || !cycleIds.length) return;
  const old = await prisma.cycle.count({
    where: { id: { in: cycleIds.map(String) }, branch: { startsWith: 'ONLINE-OLD' } }
  });
  if (old) throw Object.assign(new Error(OLD_ONLINE_MESSAGE), { status: 403 });
}

// The records that carry a course's branch follow it: its earnings, payroll and money checks.
async function moveMoney(cycleId, branch) {
  const [payments, books] = await Promise.all([
    prisma.paymentEntry.findMany({ where: { courseId: cycleId }, select: { id: true } }),
    prisma.bookPayment.findMany({ where: { enrollment: { courseId: cycleId } }, select: { id: true } })
  ]);
  const old = { branch: { startsWith: 'ONLINE-OLD' } };
  await prisma.payrollEarning.updateMany({ where: { courseId: cycleId, ...old }, data: { branch } });
  await prisma.payrollRecord.updateMany({ where: { courseId: cycleId, ...old }, data: { branch } });
  if (payments.length)
    await prisma.moneyCheck.updateMany({
      where: { kind: 'PAYMENT', recordId: { in: payments.map(p => p.id) }, ...old },
      data: { branch }
    });
  if (books.length)
    await prisma.moneyCheck.updateMany({
      where: { kind: 'BOOK', recordId: { in: books.map(b => b.id) }, ...old },
      data: { branch }
    });
}

// After an admin moved one course: the levels linked to it move too (linked levels stay in one branch), and the money
// of all of them. Returns how many linked levels moved.
export async function moveOldChain(cycle, branch) {
  await moveMoney(cycle.id, branch);
  const linked = await prisma.cycle.findMany({
    where: { chainId: cycle.chainId || cycle.id, id: { not: cycle.id }, branch: { startsWith: 'ONLINE-OLD' } },
    include: { parentCourse: true },
    orderBy: { startDate: 'asc' }
  });
  for (const level of linked) {
    const naming = level.startDate
      ? await namedCycle({
          prefix: level.parentCourse.name,
          numberingKey: level.numberingKey,
          branch,
          level: level.cycleNumber,
          startDate: level.startDate,
          exceptId: level.id
        })
      : {};
    await prisma.cycle.update({
      where: { id: level.id },
      data: {
        ...naming,
        branch,
        isOnline: true,
        venue: null,
        ...(level.archivedBy === RETIRED_BY ? { archivedAt: null, archivedBy: null } : {})
      }
    });
    await moveMoney(level.id, branch);
  }
  return linked.length;
}
