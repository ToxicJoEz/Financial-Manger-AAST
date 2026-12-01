import express from 'express';
import { protect } from '../middlewares/authMiddleware.js';
import { instructorOnly, getMyCourses, getMyCourse, markMyAttendance } from '../controllers/attendanceController.js';

// Instructor accounts: their own cycles ("My courses") and today's attendance. Nothing else is open to them.
const router = express.Router();
router.use(protect, instructorOnly);
router.get('/courses', getMyCourses);
router.get('/courses/:id', getMyCourse);
router.put('/courses/:id/attendance', markMyAttendance);

export default router;
