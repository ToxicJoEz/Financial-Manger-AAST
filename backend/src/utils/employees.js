// The academy's active branches. Starts with the original seven and is kept in step with the Branch table
// (utils/branches.js refreshes it in place), so every check of a branch uses the current list.
export const EMPLOYEE_BRANCHES = ['MIAMI', 'FOUAD', 'PORT-SAID', 'ASWAN', 'SMART', 'ONLINE', 'DOKKI'];
export const employeeName = value =>
  String(value ?? '')
    .normalize('NFC')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
export const employeeNumber = value =>
  String(value ?? '')
    .normalize('NFC')
    .replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
    .replace(/[۰-۹]/g, c => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c)))
    .trim()
    .toUpperCase();
export function employeeBranches(value) {
  const list = (Array.isArray(value) ? value : String(value || '').split(','))
    .map(b => String(b).trim().toUpperCase())
    .filter(Boolean);
  if (!list.length || list.some(b => !EMPLOYEE_BRANCHES.includes(b)))
    throw Object.assign(new Error('Choose at least one valid branch.'), { status: 400 });
  return [...new Set(list)];
}

// Employee roles. Anyone who teaches or has taught a cycle is always an INSTRUCTOR.
export const EMPLOYEE_ROLES = ['INSTRUCTOR'];
export function employeeRoles(value) {
  const list = (Array.isArray(value) ? value : String(value || '').split(','))
    .map(r => String(r).trim().toUpperCase())
    .filter(Boolean);
  if (list.some(r => !EMPLOYEE_ROLES.includes(r)))
    throw Object.assign(new Error('Choose a valid role.'), { status: 400 });
  return [...new Set(list)];
}
