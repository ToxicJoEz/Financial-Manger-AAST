import express from 'express';
import { protect } from '../middlewares/authMiddleware.js';
import { listPending, addPending, payPending, dropPending, restorePending, dropTest, placePending, deletePending } from '../controllers/pendingController.js';

// Students waiting for a course. Everyone who sees students sees it (their branches); mods act on it.
const router = express.Router();
router.use(protect);
router.get('/', listPending);
router.post('/', addPending);
router.post('/place', placePending);
router.post('/tests/:id/drop', dropTest);
router.post('/tests/:id/restore', dropTest);
router.post('/:id/pay', payPending);
router.post('/:id/drop', dropPending);
router.post('/:id/restore', restorePending);
// Permanently, for an entry added by mistake (the student record stays).
router.delete('/:id', deletePending);

export default router;
