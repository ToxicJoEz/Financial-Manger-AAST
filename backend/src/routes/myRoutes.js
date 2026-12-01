import express from 'express';
import { protect } from '../middlewares/authMiddleware.js';
import { instructorOnly, getMyCourses, getMyCourse, markMyAttendance } from '../controllers/attendanceController.js';
import { getMyTest, saveMyTest, submitMyTest } from '../controllers/finalTestController.js';

// Instructor accounts: their own cycles ("My courses") and today's attendance. Nothing else is open to them.
const router = express.Router();
router.use(protect, instructorOnly);
router.get('/courses', getMyCourses);
router.get('/courses/:id', getMyCourse);
router.put('/courses/:id/attendance', markMyAttendance);
// The course's final test: maximum score and scores, then submit (locked for the instructor after that).
router.get('/courses/:id/test', getMyTest);
router.put('/courses/:id/test', saveMyTest);
router.post('/courses/:id/test/submit', submitMyTest);

export default router;
