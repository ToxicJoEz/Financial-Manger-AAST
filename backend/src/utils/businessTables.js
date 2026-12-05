// Every table that holds business data (courses, students, employees, money, payroll, notifications).
// "User" (accounts) and "SystemLog" (the append-only activity log) are deliberately not listed.
export const BUSINESS_TABLES = [
  'Attendance',
  'FinalTestScore',
  'FinalTest',
  'MoneyCheck',
  'PaymentEntry',
  'BookPayment',
  'RetainedEnrollmentIncome',
  'PayrollEarning',
  'InstructorPaymentBatch',
  'PaymentRun',
  'PayrollRecord',
  'ImportBatch',
  'Notification',
  'PendingAssignment',
  'CourseInstructor',
  'InstructorCourseRate',
  'Enrollment',
  'PendingPayment',
  'PendingStudent',
  'TestPayment',
  'PlacementTest',
  'Student',
  'Cycle',
  'Course',
  'Instructor',
  'BranchColor'
];
// Instructor accounts lose the link to their employee first (accounts are kept).
export const truncateBusinessData = async prisma => {
  await prisma.$executeRawUnsafe('UPDATE "User" SET "instructorId" = NULL WHERE "instructorId" IS NOT NULL');
  // Employees go last, row by row: accounts point at them, so Postgres will not truncate that table.
  await prisma.$executeRawUnsafe(`TRUNCATE ${BUSINESS_TABLES.filter(t => t !== 'Instructor').map(t => `"${t}"`).join(', ')}`);
  return prisma.$executeRawUnsafe('DELETE FROM "Instructor"');
};
