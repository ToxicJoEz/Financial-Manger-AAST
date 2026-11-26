import { useState } from 'react';
import '../styles/_teaches.scss';
import CustomFilterDropdown from './CustomFilterDropdown';

// Choosing the employee for a cycle: two tabs, the employees who teach this course (from their employee info) and
// all employees. It starts on the course's own teachers when there are any.
// employees: [{ id, name, employeeId, courseIds }]; exclude: ids already on the cycle.
export default function EmployeeChoice({ employees, courseId, courseName, value, onChange, exclude = [], required, placeholder = 'Search employees by name or ID…' }) {
  const available = employees.filter(e => !exclude.includes(e.id));
  const teachers = courseId ? available.filter(e => (e.courseIds || []).includes(courseId)) : [];
  const [tab, setTab] = useState(() => (teachers.length ? 'teachers' : 'all'));
  const shown = tab === 'teachers' ? teachers : available;
  // The chosen employee stays selectable after switching tabs.
  const chosen = value && !shown.some(e => e.id === value) ? available.filter(e => e.id === value) : [];
  const label = e => `${e.name}${e.employeeId ? ' · ' + e.employeeId : ''}`;
  return <div className="employee-choice">
    {courseId && <div className="section-tabs" role="group" aria-label="Which employees to list">
      <button type="button" className={tab === 'teachers' ? 'active' : ''} aria-pressed={tab === 'teachers'} onClick={() => setTab('teachers')}>Teach {courseName || 'this course'} <span className="tab-count">{teachers.length}</span></button>
      <button type="button" className={tab === 'all' ? 'active' : ''} aria-pressed={tab === 'all'} onClick={() => setTab('all')}>All employees <span className="tab-count">{available.length}</span></button>
    </div>}
    <CustomFilterDropdown key={tab} searchable value={value} onChange={onChange} required={required} placeholder={placeholder} options={[...chosen, ...shown].map(e => ({ value: e.id, label: label(e) }))} />
    {tab === 'teachers' && !teachers.length && <small className="muted">No employee has {courseName || 'this course'} in their info yet. Pick from all employees; the course is added to them once they are assigned.</small>}
  </div>;
}
