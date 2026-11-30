import { Lock } from 'lucide-react';
import { BRANCHES } from '../Constants';
import { cleanPhone } from '../utils/people';
import { getBranchColor } from '../utils/branchColors';
import TeachesEditor from './TeachesEditor';
import '../styles/_teaches.scss';

// Roles an employee can have. For now only Instructor, which is always on for anyone who teaches or taught a cycle.
export const EMPLOYEE_ROLES = [['INSTRUCTOR', 'Instructor']];
export const roleLabel = role => EMPLOYEE_ROLES.find(([key]) => key === role)?.[1] || role;
export const rolesOf = value => String(value || '').split(',').map(r => r.trim()).filter(Boolean);

const chip = on => `appearance-px-3 appearance-py-1-5 appearance-rounded-lg appearance-text-sm appearance-font-bold appearance-border appearance-transition-colors ${on ? 'appearance-bg-blue-600 appearance-text-white appearance-border-blue-600' : 'appearance-bg-gray-50 appearance-text-gray-500 appearance-border-gray-200 appearance-hover-bg-gray-100'}`;
const toggle = (list, item) => (list.includes(item) ? list.filter(x => x !== item) : [...list, item]);

// The fields of the add and edit employee forms. value: { name, employeeId, mobile, email, branchesArray, roles,
// teaches } (teaches is null while it loads); onChange receives the fields that changed.
export default function EmployeeFormFields({ value, onChange, payrollAccess, lockedRoles = [] }) {
  const roles = value.roles || [];
  return <div className="employee-form-fields">
    <div className="employee-form-grid">
      <label><span className="input-label">Full Name</span><input type="text" className="input-field" value={value.name || ''} onChange={e => onChange({ name: e.target.value })} required /></label>
      <label><span className="input-label">Employee ID</span><input type="text" className="input-field" value={value.employeeId || ''} onChange={e => onChange({ employeeId: e.target.value })} placeholder="e.g. EMP-001" /></label>
      <label><span className="input-label">Mobile Number</span><input type="text" className="input-field" value={value.mobile || ''} inputMode="tel" onChange={e => onChange({ mobile: cleanPhone(e.target.value) })} placeholder="01xxxxxxxxx" /></label>
      <label><span className="input-label">Email</span><input type="email" className="input-field" value={value.email || ''} maxLength={160} onChange={e => onChange({ email: e.target.value })} placeholder="name@example.com" /></label>
    </div>
    <div className="employee-form-pair">
      <div><span className="input-label">Campus Branches</span><div className="flex flex-wrap gap-2">{BRANCHES.map(b => { const on = (value.branchesArray || []).includes(b); return <button key={b} type="button" aria-pressed={on} onClick={() => onChange({ branchesArray: toggle(value.branchesArray || [], b) })} className={'branch-toggle' + (on ? ' is-on' : '')} style={{ '--branch-color': getBranchColor(b) }}>{b}</button>; })}</div></div>
      <div><span className="input-label">Roles</span><div className="flex flex-wrap gap-2">{EMPLOYEE_ROLES.map(([key, label]) => {
        const locked = lockedRoles.includes(key);
        return <button key={key} type="button" aria-pressed={roles.includes(key) || locked} disabled={locked} title={locked ? 'Teaches or has taught a cycle, so always an instructor' : undefined} onClick={() => onChange({ roles: toggle(roles, key) })} className={chip(roles.includes(key) || locked) + (locked ? ' role-locked' : '')}>{locked && <Lock size={12} aria-hidden="true" />}{label}</button>;
      })}</div>{lockedRoles.includes('INSTRUCTOR') ? <small className="muted">Teaches or has taught a cycle, so always an instructor.</small> : <small className="muted">Putting this employee on a cycle makes them an instructor.</small>}</div>
    </div>
    <div>
      <span className="input-label">{payrollAccess ? 'Courses they teach and their rates' : 'Courses they teach'}</span>
      {value.teaches ? <TeachesEditor value={value.teaches} onChange={teaches => onChange({ teaches })} showRates={payrollAccess} /> : <p className="muted">Loading courses…</p>}
    </div>
  </div>;
}
