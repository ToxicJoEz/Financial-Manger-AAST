import express from 'express';
import { getReview, decideReview } from '../controllers/reviewController.js';
import { protect, managersOnly } from '../middlewares/authMiddleware.js';

// The course review: everything waiting on one course, for admins and the main mod.
const router = express.Router();
router.use(protect);
router.get('/:cycleId', managersOnly('review requests'), getReview);
router.post('/:cycleId', managersOnly('review requests'), decideReview);

export default router;
