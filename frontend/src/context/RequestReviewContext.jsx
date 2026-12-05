import { createContext } from 'react';
export const RequestReviewContext = createContext(null);
// Opens the course review (everything waiting on one course) by the course's id. Admins and the main mod.
export const CourseReviewContext = createContext(() => {});
