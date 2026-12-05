import express from 'express';
import { protect } from '../middlewares/authMiddleware.js';
import { listPending, addPending, payPending, dropPending, restorePending, dropTest, placePending } from '../controllers/pendingController.js';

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

export default router;
