import { listMoneyChecks, markMoneyChecked, unmarkMoneyChecked } from '../controllers/moneyCheckController.js';
import { getIncome, getYearlyOverview } from '../controllers/incomeController.js';
import express from 'express';
import {
  returnProcessingToUnpaid,
  returnPaidToProcessing,
  getFinances,
  initiatePayment,
  completePayment,
  initiateCoursePayment,
  completeCoursePayments,
  initiateSalarySelection,
  completeRun,
  getRunDetails
} from '../controllers/financeController.js';
import { protect, modOrAbove, payrollManager, managersOnly } from '../middlewares/authMiddleware.js';

const router = express.Router();

router.use(protect, modOrAbove);
router.get('/income', getIncome);
router.get('/overview', getYearlyOverview);

// Branch money checks: admins and the main mod only.
router.get('/checks', managersOnly('check branch money'), listMoneyChecks);
router.post('/checks', managersOnly('check branch money'), markMoneyChecked);
router.post('/checks/uncheck', managersOnly('undo money checks'), unmarkMoneyChecked);

// Everything below is payroll: admins and the main mod only.
router.use(payrollManager);
router.get('/', getFinances);
// One payment batch in full, for its detailed PDF.
router.get('/runs/:runId/details', getRunDetails);
router.post('/return-to-unpaid', returnProcessingToUnpaid);
router.post('/return-to-processing', returnPaidToProcessing);
router.post('/batches', initiatePayment);
router.post('/selected-payments', initiateSalarySelection);
router.post('/course-payments', initiateCoursePayment);
router.post('/course-payments/pay', completeCoursePayments);
router.post('/batches/:id/pay', completePayment);
router.post('/runs/:id/pay', completeRun);

export default router;
