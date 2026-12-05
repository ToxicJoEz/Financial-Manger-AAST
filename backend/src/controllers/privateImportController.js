import { rememberTeaching } from '../utils/teachingRates.js';
import { createHmac, createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import prisma, { atomic } from '../db/prisma.js';
import { parsePrivateWorkbook, phoneNumbers, privateDate } from '../utils/privateWorkbook.js';
import { nameKey, sameName, sameStudent, sharesPhone } from '../utils/studentIdentity.js';
import { importError } from '../utils/importWorkbook.js';
import { moneyMinor, numberValue } from '../utils/numbers.js';
import { employeeName, employeeNumber, employeeBranches } from '../utils/employees.js';
import { LEVEL_MAX, allowsNoLevel, namedCycle, umbrellaBranches, levelLink } from '../utils/privateCourses.js';
import { EMPLOYEE_BRANCHES } from '../utils/employees.js';
import { randomUUID } from 'node:crypto';
import { PRIVATE_SEAT_LIMIT } from '../utils/privateSeat.js';
import { importedCycleFinished } from '../utils/academyDate.js';
import { appendPayment } from '../utils/paymentLedger.js';
import { savePayrollRecord } from '../utils/payrollRecord.js';
import { auditContext } from '../utils/auditContext.js';
import { announceCourse } from '../utils/courseReview.js';

// One private workbook entry is one student. Students whose rows share merged cells form one group,
// and each group becomes one cycle in a Private umbrella (e.g. "PET 2" -> Private umbrella PET, level 2).
// Missing Private umbrellas are created on import.
const key = () => createHmac('sha256', process.env.JWT_SECRET).update('private-course-import-v2').digest('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
// Every private import goes into the Private section as a whole.
const SECTION = 'PRIVATE';
// Private umbrella names: trimmed, upper-case, 1-120 characters.
export function umbrellaName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120)
    throw importError('Umbrella name must contain 1 to 120 characters.');
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}
// Private umbrellas by name; an active one wins over an archived one with the same name.
async function privateUmbrellas() {
  const list = await prisma.course.findMany({
    where: { isPrivate: true },
    orderBy: { archivedAt: { sort: 'asc', nulls: 'first' } }
  });
  const byName = new Map();
  for (const course of list) if (!byName.has(course.name)) byName.set(course.name, course);
  return byName;
}
function claimFor(req) {
  try {
    const claim = jwt.verify(req.body.previewToken, key(), {
      algorithms: ['HS256'],
      audience: 'private-course-import'
    });
    if (claim.userId !== req.user.id || claim.parentId !== SECTION) throw new Error();
    return claim;
  } catch {
    throw importError('This preview expired or belongs to another user or umbrella. Upload again.', 403);
  }
}
const snapshot = matches =>
  matches
    .map(s => ({ id: s.id, updatedAt: s.updatedAt, archived: Boolean(s.deletedAt) }))
    .sort((a, b) => a.id.localeCompare(b.id));
// An existing student is reused only when both the name and the phone match (siblings share phones).
const match = (row, students) => students.filter(s => sameStudent(s, row));
// Students who share the phone under a different name (e.g. a sibling): shown, but never reused.
const phoneOnly = (row, students) =>
  students.filter(s => !s.deletedAt && sharesPhone(s, row.mobile) && !sameName(s, row.name)).map(s => s.name);
const studentFields = {
  id: true,
  name: true,
  englishName: true,
  mobile: true,
  registrationNumber: true,
  deletedAt: true,
  updatedAt: true
};

// Per-student checks.
function studentErrors(row) {
  const errors = [];
  if (typeof row.name !== 'string' || !row.name.trim() || row.name.length > 160)
    errors.push('Student name is required (up to 160 characters).');
  if (typeof row.mobile !== 'string' || row.mobile.length > 100 || !phoneNumbers(row.mobile).length)
    errors.push('A valid student phone number is required.');
  if (row.currency && !/^EGP$/i.test(row.currency)) errors.push('Only EGP tuition is supported.');
  try {
    if (row.amount === '') throw new Error();
    moneyMinor(row.amount, 'Tuition');
  } catch {
    errors.push('Enter nonnegative tuition, or 0 for exemption.');
  }
  return errors;
}

// Cycle-level checks, read from the group's first row.
function cycleErrors(lead) {
  const errors = [];
  try {
    umbrellaName(lead.umbrellaName);
  } catch {
    errors.push('Enter the umbrella name (e.g. KET).');
  }
  if (lead.dateIssues?.endDate && !lead.endDate && !lead.clearEndDate)
    errors.push('Correct the invalid source end date, or confirm it is unknown.');
  const start = privateDate(lead.startDate),
    end = privateDate(lead.endDate);
  if (!start.value) errors.push('Correct the start date.');
  if (lead.endDate && !end.value) errors.push('Correct the end date.');
  if (start.value && end.value && end.value < start.value) errors.push('End date must be on or after start date.');
  try {
    if (lead.hours === '' || numberValue(lead.hours, 'Teaching hours') <= 0) throw new Error();
  } catch {
    errors.push('Enter positive teaching hours.');
  }
  try {
    employeeBranches([lead.branch]);
  } catch {
    errors.push('Choose a branch.');
  }
  try {
    moneyMinor(lead.hourlyRate, 'Cycle employee hourly rate');
  } catch {
    errors.push('Enter the employee hourly rate for this cycle.');
  }
  return errors;
}

const groupFingerprint = (parentId, members) =>
  hash(
    `${parentId}:group:${members
      .map(r => r.fingerprint)
      .sort()
      .join(',')}`
  );
const validLevel = value => Number.isInteger(value) && value >= 1 && value <= LEVEL_MAX;
// A reviewed level: a number, or null (left empty) for exam umbrellas such as IELTS.
const reviewedLevel = value => (value === null || value === undefined || value === '' ? null : Number(value));

// Builds the cycle plan: groups, their Private umbrella and level, and every problem to fix first.
// `numbers` holds levels the reviewer typed; otherwise the level comes from the file ("PET 2" -> level 2).
// Names follow "<umbrella> <level> - <start month>", with "(n)" added on import for repeats.
async function planGroups(parentId, rows, numbers = {}) {
  const byGroup = new Map();
  for (const row of rows) byGroup.set(row.groupId, [...(byGroup.get(row.groupId) || []), row]);
  const subByName = await privateUmbrellas();
  const imported = new Set(
    (
      await prisma.importBatch.findMany({
        where: { fingerprint: { in: [...byGroup.values()].map(m => groupFingerprint(parentId, m)) } },
        select: { fingerprint: true }
      })
    ).map(b => b.fingerprint)
  );
  const groups = [...byGroup.entries()].map(([id, members]) => {
    members.sort((a, b) => a.sourceRow - b.sourceRow);
    const lead = members[0];
    let name = '';
    try {
      name = umbrellaName(lead.umbrellaName);
    } catch {}
    const amounts = members.map(r => Number(r.amount)).filter(Number.isFinite);
    return {
      id,
      rowIds: members.map(r => r.id),
      sheetId: lead.sheetId,
      sheet: lead.sheet,
      sourceRows: members.map(r => r.sourceRow),
      umbrellaName: name,
      newUmbrella: Boolean(name) && !subByName.has(name),
      fee: amounts.length ? Math.max(...amounts) : '',
      sharedAmount: lead.sharedAmount || null,
      alreadyImported: imported.has(groupFingerprint(parentId, members)),
      errors: [
        ...cycleErrors(lead),
        ...(lead.branch &&
        subByName.has(name) &&
        !umbrellaBranches(subByName.get(name)).includes(String(lead.branch).toUpperCase())
          ? [`${name} is not open for ${lead.branch}. Open it for that branch on its umbrella card first.`]
          : []),
        ...(subByName.get(name)?.archivedAt ? [`Restore the ${name} umbrella before importing into it.`] : []),
        ...(members.length > PRIVATE_SEAT_LIMIT
          ? [`A private cycle holds at most ${PRIVATE_SEAT_LIMIT} students; this group has ${members.length}.`]
          : [])
      ],
      members,
      requested: Object.hasOwn(numbers, id) ? reviewedLevel(numbers[id]) : lead.cycleNumber
    };
  });
  // A group can be the next level of an existing cycle in the same private umbrella and branch.
  const umbrellaIds = [...new Set(groups.map(g => subByName.get(g.umbrellaName)?.id).filter(Boolean))];
  const earlier = umbrellaIds.length
    ? await prisma.cycle.findMany({
        where: { parentCourseId: { in: umbrellaIds }, archivedAt: null },
        select: { id: true, name: true, cycleNumber: true, branch: true, isOnline: true, startDate: true, parentCourseId: true },
        orderBy: [{ startDate: 'desc' }, { name: 'asc' }],
        take: 500
      })
    : [];
  for (const group of groups) {
    const lead = group.members[0],
      umbrella = subByName.get(group.umbrellaName),
      start = privateDate(lead.startDate).value;
    group.followable = umbrella
      ? earlier
          .filter(
            c =>
              c.parentCourseId === umbrella.id &&
              c.branch === String(lead.branch || '').toUpperCase() &&
              (!start || !c.startDate || c.startDate <= new Date(start + 'T00:00:00Z'))
          )
          .slice(0, 50)
          .map(c => ({ id: c.id, name: c.name, cycleNumber: c.cycleNumber, isOnline: c.isOnline }))
      : [];
  }
  for (const group of groups) {
    if (!group.umbrellaName || group.alreadyImported) continue;
    group.numberSource = Object.hasOwn(numbers, group.id) ? 'reviewed' : 'file';
    group.cycleNumber = group.requested;
    if (group.requested == null && allowsNoLevel(group.umbrellaName)) group.numberless = true;
    else if (group.requested == null) {
      group.errors.push('Enter the level for this cycle.');
      group.numberSource = 'missing';
    } else if (!validLevel(group.requested)) group.errors.push('Level must be a whole number from 1 up.');
  }
  return {
    groups,
    umbrellas: [...subByName.values()].map(s => ({
      id: s.id,
      name: s.name,
      bookPrice: s.bookPrice,
      archivedAt: s.archivedAt
    }))
  };
}

const publicGroup = ({ members, requested, ...group }) => group;

async function preview(req, res, claim) {
  const students = await prisma.student.findMany({ select: studentFields });
  const { groups, umbrellas } = await planGroups(claim.parentId, claim.parsed.rows, claim.numbers || {});
  const groupOf = new Map(groups.flatMap(g => g.rowIds.map(id => [id, g.id])));
  const rows = claim.parsed.rows.map(row => ({
    ...row,
    groupId: groupOf.get(row.id),
    matches: match(row, students),
    sharedPhone: phoneOnly(row, students),
    errors: studentErrors(row)
  }));
  const { exp, iat, ...payload } = claim;
  const previewToken = jwt.sign(
    { ...payload, studentVersions: Object.fromEntries(rows.map(r => [r.id, snapshot(r.matches)])) },
    key(),
    { algorithm: 'HS256', expiresIn: '30m' }
  );
  res.json({
    sheets: claim.parsed.sheets,
    rows,
    groups: groups.map(publicGroup),
    umbrellas,
    newUmbrellas: [...new Set(groups.filter(g => g.newUmbrella && !g.alreadyImported).map(g => g.umbrellaName))],
    warnings: claim.parsed.warnings,
    previewToken
  });
}

export const previewPrivateImport = async (req, res, next) => {
  try {
    const parsed = await parsePrivateWorkbook(req.body);
    let fileName = 'Private courses.xlsx';
    try {
      fileName = decodeURIComponent(req.headers['x-file-name'] || fileName).slice(0, 200);
    } catch {}
    await preview(req, res, {
      userId: req.user.id,
      parentId: SECTION,
      parsed,
      fileName,
      aud: 'private-course-import'
    });
  } catch (error) {
    next(error);
  }
};

const studentFieldsEditable = ['name', 'mobile', 'amount'];
const cycleFieldsEditable = ['startDate', 'endDate', 'hours', 'branch', 'hourlyRate', 'clearEndDate', 'umbrellaName', 'isOnline'];

export const reviewPrivateImport = async (req, res, next) => {
  try {
    const claim = claimFor(req);
    const { edits = {}, numbers = {} } = req.body;
    if (
      !edits ||
      typeof edits !== 'object' ||
      Array.isArray(edits) ||
      typeof numbers !== 'object' ||
      Array.isArray(numbers)
    )
      throw importError('Review the edited rows first.');
    claim.parsed.rows = claim.parsed.rows.map(row => {
      const edit = edits[row.id] || {};
      const allowed = [...studentFieldsEditable, ...cycleFieldsEditable];
      return { ...row, ...Object.fromEntries(allowed.filter(k => Object.hasOwn(edit, k)).map(k => [k, edit[k]])) };
    });
    claim.numbers = Object.fromEntries(
      Object.entries(numbers)
        .filter(([id, value]) => claim.parsed.rows.some(r => r.groupId === id) && value !== '' && value != null)
        .map(([id, value]) => [id, Number(value)])
    );
    await preview(req, res, claim);
  } catch (error) {
    next(error);
  }
};

export const commitPrivateImport = atomic(
  async (req, res, next) => {
    try {
      const claim = claimFor(req);
      req.auditFileName = claim.fileName;
      const ids = req.body.rowIds;
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 500 ||
        new Set(ids).size !== ids.length ||
        ids.some(id => !claim.parsed.rows.some(r => r.id === id))
      )
        throw importError('Select valid private course entries.');
      const numbers = req.body.numbers && typeof req.body.numbers === 'object' ? req.body.numbers : {};
      // Groups imported as the next level of an existing cycle: { groupId: previousCycleId }.
      const links =
        req.body.links && typeof req.body.links === 'object' && !Array.isArray(req.body.links) ? req.body.links : {};
      const selectedRows = claim.parsed.rows.filter(r => ids.includes(r.id));
      const { groups } = await planGroups(SECTION, selectedRows, numbers);
      for (const group of groups) {
        const whole = claim.parsed.rows.filter(r => r.groupId === group.id);
        if (whole.length !== group.members.length)
          throw importError(
            `${group.sheet}, rows ${whole.map(r => r.sourceRow).join(', ')} study together. Select all of them or none.`
          );
        const problems = [
          ...group.errors,
          ...group.members.flatMap(r => studentErrors(r).map(e => `${r.name || 'Row ' + r.sourceRow}: ${e}`))
        ];
        if (problems.length)
          throw importError(`${group.sheet}, row ${group.sourceRows.join('/')}: ${problems.join(' ')}`);
        if (group.alreadyImported)
          throw importError('One or more selected cycles were already imported. Review the file again.', 409);
        if (!Object.hasOwn(numbers, group.id) || reviewedLevel(numbers[group.id]) !== group.cycleNumber)
          throw importError('Cycle levels changed since the preview. Review the file again.', 409);
      }
      const students = await prisma.student.findMany({ select: studentFields }),
        choices = req.body.students || {},
        sheetChoices = req.body.employees || {},
        newUmbrellas = req.body.newUmbrellas || {},
        assigned = new Map();
      for (const row of selectedRows)
        if (JSON.stringify(snapshot(match(row, students))) !== JSON.stringify(claim.studentVersions[row.id]))
          throw importError(`Student matches changed for ${row.name}. Review the workbook again.`, 409);
      // Resolve each sheet once. Its selected employee owns all of that sheet's assignments.
      for (const sheet of claim.parsed.sheets.filter(s => selectedRows.some(r => r.sheetId === s.id))) {
        const choice = sheetChoices[sheet.id];
        if (!choice || !['existing', 'new'].includes(choice.mode))
          throw importError(`Choose an existing or new employee for ${sheet.name}.`);
        let employee;
        if (choice.mode === 'existing') {
          employee = await prisma.instructor.findUnique({ where: { id: choice.employeeId || '' } });
          if (!employee || employee.archivedAt) throw importError(`Choose an active employee for ${sheet.name}.`, 409);
        } else {
          const name = employeeName(choice.name),
            employeeId = employeeNumber(choice.employeeId);
          if (!name || name.length > 160 || employeeId.length > 80)
            throw importError('Enter a valid new employee name and ID.');
          const branches = employeeBranches(groups.filter(g => g.sheetId === sheet.id).map(g => g.members[0].branch));
          employee = await prisma.instructor.create({
            data: { name, employeeId: employeeId || null, branches: branches.join(',') }
          });
        }
        assigned.set(sheet.id, { employee });
      }
      // Private umbrellas: reuse existing ones; create missing ones with the reviewer's book price,
      // open for the branches their imported cycles run in.
      const subByName = await privateUmbrellas();
      const createdUmbrellas = [];
      for (const name of [...new Set(groups.map(g => g.umbrellaName))]) {
        const existing = subByName.get(name);
        if (existing) {
          if (existing.archivedAt) throw importError(`Restore the ${name} umbrella before importing into it.`, 409);
          continue;
        }
        const settings = newUmbrellas[name] || {};
        const used = new Set(
          groups.filter(g => g.umbrellaName === name).map(g => String(g.members[0].branch).toUpperCase())
        );
        const sub = await prisma.course.create({
          data: {
            isPrivate: true,
            code: null,
            branches: EMPLOYEE_BRANCHES.filter(b => used.has(b)).join(',') || 'MIAMI',
            name,
            bookPrice: Number(moneyMinor(settings.bookPrice ?? 0, `${name} book price`)) / 100
          }
        });
        subByName.set(name, sub);
        createdUmbrellas.push(name);
      }
      let created = 0,
        reused = 0;
      const cycles = [],
        selectedByPhone = new Map();
      for (const group of groups) {
        const lead = group.members[0],
          sub = subByName.get(group.umbrellaName);
        const enrolled = [];
        for (const row of group.members) {
          const candidates = match(row, students);
          let student;
          const selected = choices[row.id];
          if (selected) {
            student = candidates.find(s => s.id === selected);
            if (!student || student.deletedAt)
              throw importError(`Select an active matching student for ${row.name}.`, 409);
          } else if (candidates.length === 1 && !candidates[0].deletedAt) student = candidates[0];
          else if (candidates.length)
            throw importError(`Choose a matching student for ${row.name}; archived profiles must be restored first.`);
          else {
            student = await prisma.student.create({
              data: {
                name: row.name.trim(),
                englishName: row.name.trim(),
                mobile: row.mobile.trim(),
                registrationNumber: null
              }
            });
            students.push(student);
            created++;
          }
          // One phone may belong to several students (siblings); the same phone and name is one student.
          const phones = phoneNumbers(row.mobile).map(p => p + '|' + nameKey(row.name)),
            previous = phones.map(p => selectedByPhone.get(p)).filter(Boolean);
          if (previous.some(id => id !== student.id))
            throw importError(`The same name and phone were assigned to different students in this import. Review ${row.name}.`);
          if (enrolled.some(e => e.student.id === student.id))
            throw importError(`${row.name} appears twice in the same group. Review the workbook.`);
          phones.forEach(p => selectedByPhone.set(p, student.id));
          if (candidates.length) reused++;
          enrolled.push({ row, student });
        }
        const { employee } = assigned.get(group.sheetId),
          hourlyRate = Number(moneyMinor(lead.hourlyRate, 'Cycle employee hourly rate')) / 100,
          isFinished = importedCycleFinished(lead.endDate);
        // The standard fee is the highest amount in the group; lower amounts are fully paid discounts.
        const fee = Number(moneyMinor(group.fee)) / 100;
        const cycleId = randomUUID();
        const startDate = new Date(lead.startDate + 'T00:00:00Z');
        // Same rules as creating a next level by hand: same umbrella and branch, not starting earlier.
        const link = await levelLink({
          previousCycleId: links[group.id] || null,
          numberingKey: sub.id,
          branch: lead.branch,
          id: cycleId,
          startDate
        });
        const cycle = await prisma.cycle.create({
          data: {
            id: cycleId,
            ...link,
            parentCourseId: sub.id,
            createdById: req.user.id,
            numberingKey: sub.id,
            cycleNumber: group.cycleNumber,
            ...(await namedCycle({
              prefix: sub.name,
              numberingKey: sub.id,
              branch: lead.branch,
              level: group.cycleNumber,
              startDate: new Date(lead.startDate + 'T00:00:00Z')
            })),
            branch: lead.branch,
            isOnline: lead.isOnline === true,
            startDate: new Date(lead.startDate + 'T00:00:00Z'),
            endDate: lead.endDate ? new Date(lead.endDate + 'T00:00:00Z') : null,
            isFinished,
            totalHours: numberValue(lead.hours),
            courseFee: fee
          }
        });
        const batch = await prisma.importBatch.create({
          data: {
            fingerprint: groupFingerprint(SECTION, group.members),
            fileName: claim.fileName,
            parentCourseId: sub.id,
            cycleId: cycle.id,
            recordedBy: req.user.username,
            studentCount: enrolled.length
          }
        });
        for (const [index, { row, student }] of enrolled.entries()) {
          const amount = Number(moneyMinor(row.amount)) / 100;
          const enrollment = await prisma.enrollment.create({
            data: {
              courseId: cycle.id,
              studentId: student.id,
              customFee: amount === 0 ? 0 : amount === fee ? null : amount
            }
          });
          if (amount > 0)
            await appendPayment(enrollment, cycle, student, req.user, {
              amountMinor: moneyMinor(amount),
              kind: 'PAYMENT',
              note: group.sharedAmount
                ? `Paid tuition imported from private course workbook (share of ${group.sharedAmount.total} EGP for ${group.sharedAmount.students} students).`
                : 'Paid tuition imported from private course workbook.',
              paymentMethod: 'UNSPECIFIED',
              paymentDateKnown: false,
              idempotencyKey: `private-import:${batch.id}:${index}`,
              importBatchId: batch.id
            });
        }
        await prisma.courseInstructor.create({
          data: {
            courseId: cycle.id,
            instructorId: employee.id,
            hourlyRate,
            hoursTaught: isFinished ? Number(lead.hours) : null
          }
        });
        await rememberTeaching({ cycleId: cycle.id, instructorId: employee.id, hourlyRate });
        if (isFinished) await savePayrollRecord(cycle.id);
        cycles.push({ id: cycle.id, name: cycle.name, parentCourseId: sub.id, students: enrolled.length });
        // Each imported cycle is its own "new course" notification for its branch.
        await announceCourse(cycle.id, { except: [req.user.id] });
      }
      const audit = auditContext.getStore();
      if (audit)
        audit.records = selectedRows.map(row => ({
          ...row,
          selectedStudent: choices[row.id] || null,
          employee: assigned.get(row.sheetId).employee.id
        }));
      res.status(201).json({
        cycles,
        created,
        reused,
        enrolled: selectedRows.length,
        createdUmbrellas,
        message: `Imported ${cycles.length} private cycles for ${selectedRows.length} students.`
      });
    } catch (error) {
      next(error);
    }
  },
  { timeout: 120000 }
);
