import { moneyMinor } from './numbers.js';
const money = minor => {
  if (minor > BigInt(Number.MAX_SAFE_INTEGER))
    throw Object.assign(new Error('Income exceeds the supported reporting range.'), {
      status: 400
    });
  return Number(minor) / 100;
};
// Income from cycles (tuition and books) and from placement tests (their payments).
export function incomeReport(cycles, tests = []) {
  let total = 0n,
    bookTotal = 0n,
    testTotal = 0n,
    students = 0,
    full = 0,
    discounted = 0,
    exempt = 0;
  const branches = new Map();
  const branchRow = code => {
    if (!branches.has(code))
      branches.set(code, { branch: code, minor: 0n, tuitionMinor: 0n, bookMinor: 0n, testMinor: 0n, cycles: 0, students: 0, testCount: 0 });
    return branches.get(code);
  };
  const testRows = tests.map(t => {
    const branch = branchRow(t.branch);
    branch.minor += t.amountMinor;
    branch.testMinor += t.amountMinor;
    branch.testCount++;
    testTotal += t.amountMinor;
    return { id: t.id, student: t.studentName, branch: t.branch, paidAt: t.paidAt, month: t.month, amount: money(t.amountMinor) };
  });
  const rows = cycles.map(cycle => {
    let collected = (cycle.retainedIncome || []).reduce((sum, r) => sum + r.tuitionMinor, 0n),
      books = (cycle.retainedIncome || []).reduce((sum, r) => sum + r.bookMinor, 0n);
    const counts = {
      full: 0,
      discounted: 0,
      exempt: 0
    };
    const fee = moneyMinor(cycle.courseFee);
    for (const enrollment of cycle.enrollments) {
      if (enrollment.financialArchivedAt) continue;
      const paid = moneyMinor(enrollment.amountPaid);
      collected += paid;
      books += (enrollment.bookPayments || []).reduce((sum, p) => sum + BigInt(p.amountMinor), 0n);
      counts[paid === 0n ? 'exempt' : paid < fee ? 'discounted' : 'full']++;
    }
    const count = counts.full + counts.discounted + counts.exempt;
    total += collected;
    bookTotal += books;
    students += count;
    full += counts.full;
    discounted += counts.discounted;
    exempt += counts.exempt;
    const branch = branchRow(cycle.branch);
    branch.minor += collected + books;
    branch.tuitionMinor += collected;
    branch.bookMinor += books;
    branch.cycles++;
    branch.students += count;
    return {
      id: cycle.id,
      parentCourseId: cycle.parentCourseId,
      name: cycle.name,
      isPrivate: Boolean(cycle.parentCourse.isPrivate),
      isOnline: Boolean(cycle.isOnline),
      privateStudents: cycle.parentCourse.isPrivate ? cycle.enrollments.map(e => e.student?.name).filter(Boolean) : [],
      courseCode: cycle.parentCourse.code || '',
      branch: cycle.branch,
      startDate: cycle.startDate,
      endDate: cycle.endDate,
      archivedAt: cycle.archivedAt,
      students: count,
      types: counts,
      tuition: money(collected),
      books: money(books),
      income: money(collected + books)
    };
  });
  return {
    summary: {
      tuition: money(total),
      books: money(bookTotal),
      tests: money(testTotal),
      testCount: testRows.length,
      income: money(total + bookTotal + testTotal),
      cycles: rows.length,
      students,
      full,
      discounted,
      exempt
    },
    cycles: rows,
    tests: testRows,
    branches: [...branches.values()]
      .map(({ minor, tuitionMinor, bookMinor, testMinor, ...branch }) => ({
        ...branch,
        tuition: money(tuitionMinor),
        books: money(bookMinor),
        tests: money(testMinor),
        income: money(minor)
      }))
      .sort((a, b) => b.income - a.income || a.branch.localeCompare(b.branch))
  };
}
