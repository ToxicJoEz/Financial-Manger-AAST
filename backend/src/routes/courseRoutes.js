import { getCycleTest, saveCycleTest, reopenCycleTest } from '../controllers/finalTestController.js';
import { getCycleAttendance, setCycleAttendance } from '../controllers/attendanceController.js';
import { getRemovedEnrollments, adjustRemovedEnrollment } from '../controllers/removedEnrollmentController.js';
import {
  deletionPreview,
  permanentlyDelete,
  bulkCycleDeletionPreview,
  bulkDeleteCycles
} from '../controllers/permanentDeletionController.js';
import { getPayments, recordPayment, reversePayment, settleEnrollment } from '../controllers/paymentController.js';
import { updateBookStatus } from '../controllers/bookController.js';
import express from 'express';
import {
  getCourses,
  createCourse,
  updateCourse,
  deleteCourse,
  assignInstructor,
  replaceInstructor,
  restoreCourse,
  removeInstructor,
  markFinished,
  revertFinish,
  getCourseEnrollments,
  enrollStudent,
  updateEnrollment,
  removeEnrollment,
  bulkArchiveCourses,
  getCyclesOverview,
  closeInstructorHours,
  reopenInstructorHours,
  approveCycle,
  rejectCycle,
  getCyclesSheet
} from '../controllers/courseController.js';
import {
  protect,
  modOrAbove,
  cycleInBranch,
  bulkCyclesInBranch,
  confirmedMoneyGuard,
  managersOnly,
  noStudentRemovalByBranchMod,
  branchModsCannot
} from '../middlewares/authMiddleware.js';

const router = express.Router();

router.use(protect);
router.param('id', cycleInBranch);
// Attendance: everyone who can see the cycle sees it; admins and the main mod correct any day.
router.get('/:id/attendance', getCycleAttendance);
router.put('/:id/attendance', managersOnly('correct attendance'), setCycleAttendance);
// Final test: everyone who can see the cycle sees it; admins and the main mod change it or unlock it.
router.get('/:id/test', getCycleTest);
router.put('/:id/test', managersOnly('change final test results'), saveCycleTest);
router.post('/:id/test/reopen', managersOnly('unlock final test results'), reopenCycleTest);
router.get('/:id/removed-enrollments', modOrAbove, getRemovedEnrollments);
router.post(
  '/:id/removed-enrollments/:removalId/adjust',
  modOrAbove,
  branchModsCannot('adjust removed students'),
  adjustRemovedEnrollment
);
router.get('/:id/deletion-preview', modOrAbove, deletionPreview('cycle'));
router.delete('/:id/permanent', modOrAbove, confirmedMoneyGuard('cycle'), permanentlyDelete('cycle'));

router.get('/bulk-deletion-preview', modOrAbove, bulkCyclesInBranch, bulkCycleDeletionPreview);
router.get('/overview', getCyclesOverview);
router.get('/sheet', managersOnly('use the sheet view'), getCyclesSheet);
router.get('/', getCourses);
router.get('/:id', getCourses);
router.post('/bulk-archive', modOrAbove, bulkCyclesInBranch, bulkArchiveCourses);
router.post('/bulk-delete', modOrAbove, bulkCyclesInBranch, confirmedMoneyGuard('cycle'), bulkDeleteCycles);
router.post('/', modOrAbove, createCourse);
router.put('/:id', modOrAbove, updateCourse);
router.delete('/:id', modOrAbove, deleteCourse);
router.post('/:id/instructors', assignInstructor);
router.delete('/:id/instructors/:courseInstructorId', removeInstructor);
router.post('/:id/instructors/:courseInstructorId/replace', replaceInstructor);
router.post('/:id/restore', modOrAbove, restoreCourse);
router.post('/:id/approve', managersOnly('approve cycles'), approveCycle);
router.post('/:id/reject', managersOnly('reject cycles'), rejectCycle);
router.post('/:id/finish', modOrAbove, markFinished);
// Reopening a completed cycle, and undoing an early close, is for admins and the main mod.
// Admins and the main mod reopen any cycle; a branch mod reopens a cycle they created until its money is checked.
router.post('/:id/revert', modOrAbove, revertFinish);
// Closing an employee's hours early: direct for admins and the main mod, a request for everyone else.
router.post('/:id/instructors/:courseInstructorId/close', closeInstructorHours);
router.post(
  '/:id/instructors/:courseInstructorId/reopen',
  managersOnly('reopen closed employee hours'),
  reopenInstructorHours
);

// Enrollment routes (accessible to all authenticated users)
// Users only view cycles; they may still request employee changes (approved by the main mod).
router.post(
  '/:id/enrollments/:enrollmentId/books',
  modOrAbove,
  branchModsCannot('mark books unpaid', req => req.body?.status === 'UNPAID'),
  updateBookStatus
);
router.get('/:id/enrollments', getCourseEnrollments);
router.post('/:id/enrollments', modOrAbove, enrollStudent);
router.put('/:id/enrollments/:enrollmentId', modOrAbove, updateEnrollment);
router.delete('/:id/enrollments/:enrollmentId', modOrAbove, noStudentRemovalByBranchMod, removeEnrollment);

// Payment history (amounts, methods, receipts) is for admins and mods; users only see paid / not paid.
router.get('/:id/enrollments/:enrollmentId/payments', modOrAbove, getPayments);
router.post('/:id/enrollments/:enrollmentId/payments', modOrAbove, recordPayment);
// Unpaid students (carried into a next level) are settled in one step: full, discounted or exempt.
router.post('/:id/enrollments/:enrollmentId/settle', modOrAbove, settleEnrollment);
router.post(
  '/:id/enrollments/:enrollmentId/payments/:paymentId/reverse',
  modOrAbove,
  branchModsCannot('undo payments'),
  reversePayment
);

export default router;
