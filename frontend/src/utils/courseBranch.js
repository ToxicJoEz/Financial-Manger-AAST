import { BRANCH_INFO } from '../Constants';

// The branch picked on the Courses page, carried into the cycle lists while moving around Courses.
// A branch that was removed (or is kept only as history) is never remembered: it would filter lists with no way to see it.
const KEY = 'aast-course-branch';
const current = branch => (!BRANCH_INFO.size || BRANCH_INFO.get(branch)?.active ? branch : '');
export const getCourseBranch = () => {
  try {
    return current(sessionStorage.getItem(KEY) || '');
  } catch {
    return '';
  }
};
export const setCourseBranch = branch => {
  try {
    if (current(branch)) sessionStorage.setItem(KEY, branch);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Private windows may block storage; the filter then simply isn't remembered.
  }
};
