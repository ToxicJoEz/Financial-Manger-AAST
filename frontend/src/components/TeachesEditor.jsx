import { useEffect, useState } from 'react';
import axios from 'axios';
import { X } from 'lucide-react';
import CustomFilterDropdown from './CustomFilterDropdown';
import '../styles/_teaches.scss';

// Group or Private, in the section's colour so it reads at a glance.
export const KindTag = ({ course }) => <span className={'kind-tag ' + (course?.isPrivate ? 'is-private-kind' : 'is-group-kind')}>{course?.isPrivate ? 'Private' : 'Group'}</span>;

// The umbrella courses an employee teaches, picked from the available courses, each with the employee's usual hourly
// rate (admins and the main mod only). value: [{ courseId, hourlyRate }].
export default function TeachesEditor({ value, onChange, showRates }) {
  const [courses, setCourses] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    axios.get('/courses', { signal: controller.signal }).then(({ data }) => setCourses(data)).catch(() => { if (!controller.signal.aborted) setCourses([]); });
    return () => controller.abort();
  }, []);
  const byId = new Map((courses || []).map(c => [c.id, c]));
  const chosen = new Set(value.map(t => t.courseId));
  const label = c => `${c.name}${c.code ? ' · ' + c.code : ''} · ${c.isPrivate ? 'Private' : 'Group'}`;
  const options = (courses || []).filter(c => !c.archivedAt && !chosen.has(c.id)).sort((a, b) => a.name.localeCompare(b.name)).map(c => ({ value: c.id, label: label(c), render: <span className="teaches-option"><b dir="auto">{c.name}</b>{c.code && <small>{c.code}</small>}<KindTag course={c} /></span> }));
  const setRate = (courseId, hourlyRate) => onChange(value.map(t => (t.courseId === courseId ? { ...t, hourlyRate } : t)));
  return <div className="teaches-editor">
    <CustomFilterDropdown searchable value="" onChange={id => id && onChange([...value, { courseId: id, hourlyRate: '' }])} placeholder={courses ? 'Add a course this employee teaches…' : 'Loading courses…'} options={options} />
    {value.length > 0 && <ul className="teaches-list">{value.map(t => {
      const c = byId.get(t.courseId) || t.course;
      return <li key={t.courseId}>
        <span className="teaches-name"><b dir="auto">{c?.name || 'Course'}</b>{c?.code && <small>{c.code}</small>}</span>{c && <KindTag course={c} />}
        {showRates && <label className="teaches-rate"><input className="input-field" type="number" min="0" step="0.01" inputMode="decimal" aria-label={`Usual hourly rate for ${c?.name || 'this course'}`} placeholder="Rate" value={t.hourlyRate ?? ''} onChange={e => setRate(t.courseId, e.target.value)} /><span>EGP / hr</span></label>}
        <button type="button" className="icon-button" aria-label={`Remove ${c?.name || 'course'}`} onClick={() => onChange(value.filter(x => x.courseId !== t.courseId))}><X size={14} /></button>
      </li>;
    })}</ul>}
    {showRates && value.length > 0 && <small className="muted">The rate is filled in as a suggestion when this employee is put on a cycle of that course, and can be changed there.</small>}
  </div>;
}
