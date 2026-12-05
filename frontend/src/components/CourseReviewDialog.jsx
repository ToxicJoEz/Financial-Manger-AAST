import { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { ClipboardCheck, BookOpen, Check, X, Clock3, Pencil, Plus, Trash2, RotateCcw, Lock } from 'lucide-react';
import Dialog from './Dialog';
import PrivateBadge from './PrivateBadge';
import EmployeeChoice from './EmployeeChoice';
import RateSuggestion from './RateSuggestion';
import DateInput from './DateInput';
import CycleScheduleFields from './CycleScheduleFields';
import { useNames } from '../context/NamesContext';
import { useSuggestedRate } from '../utils/useSuggestedRate';
import { getBranchColor } from '../utils/branchColors';
import '../styles/_assignmentReview.scss';
import '../styles/_courseReview.scss';

// The course review (admins and the main mod): everything waiting on one course in one place. The new course and each
// employee request are accepted (changed first if needed), rejected, or left for later. Rejecting the new course
// rejects everything on it. Whoever asked gets one answer listing what happened.
const ICONS = { ASSIGN: Plus, REPLACE: RotateCcw, REMOVE: Trash2, CLOSE_HOURS: Lock };
const day = value => (value ? String(value).slice(0, 10) : '');
// The course fields that can be changed while reviewing, with the words used in the answer.
const FIELDS = [
  ['cycleNumber', 'level'],
  ['startDate', 'start date'],
  ['endDate', 'end date'],
  ['courseFee', 'fee'],
  ['totalHours', 'hours'],
  ['isOnline', 'online'],
  ['venue', 'room'],
  ['classStartTime', 'class time'],
  ['classEndTime', 'class time'],
  ['details', 'description']
];
const formOf = c => ({
  cycleNumber: c.cycleNumber ?? '',
  startDate: day(c.startDate),
  endDate: day(c.endDate),
  courseFee: c.courseFee ?? '',
  totalHours: c.totalHours ?? '',
  isOnline: Boolean(c.isOnline),
  venue: c.venue || '',
  classStartTime: c.classStartTime || '',
  classEndTime: c.classEndTime || '',
  details: c.details || ''
});

function Choice({ value, onChange, disabled, later = true }) {
  return <div className="review-choice" role="group" aria-label="Decision">
    <button type="button" disabled={disabled} className={value === 'approve' ? 'is-on is-accept' : ''} aria-pressed={value === 'approve'} onClick={() => onChange('approve')}><Check size={14} />Accept</button>
    <button type="button" disabled={disabled} className={value === 'reject' ? 'is-on is-reject' : ''} aria-pressed={value === 'reject'} onClick={() => onChange('reject')}><X size={14} />Reject</button>
    {later && <button type="button" disabled={disabled} className={value === 'later' ? 'is-on' : ''} aria-pressed={value === 'later'} onClick={() => onChange('later')}><Clock3 size={14} />Later</button>}
  </div>;
}

function RequestRow({ request, cycle, employees, value, onChange, forced }) {
  const { nameOf } = useNames();
  const Icon = ICONS[request.type] || Plus;
  const picksEmployee = ['ASSIGN', 'REPLACE'].includes(request.type);
  const chosenEmployee = value.instructorId || request.instructor?.id;
  const suggestion = useSuggestedRate({ enabled: picksEmployee, instructorId: chosenEmployee, cycleId: cycle.id, value: value.hourlyRate ?? '', setValue: hourlyRate => onChange({ ...value, hourlyRate }) });
  const decision = forced || value.decision;
  const onCourse = cycle.instructors.map(i => i.instructorId);
  return <article className={'review-item is-' + decision}>
    <header>
      <span className="review-item-icon"><Icon size={16} /></span>
      <div><strong dir="auto">{request.label}</strong><small>Asked by {nameOf(request.submittedBy?.username)} · {new Date(request.createdAt).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' })}</small></div>
      <Choice value={decision} disabled={Boolean(forced)} onChange={d => onChange({ ...value, decision: d })} />
    </header>
    {decision === 'approve' && <div className="review-item-edit">
      {picksEmployee && <label>Employee<EmployeeChoice employees={employees} courseId={cycle.parentCourse?.id} courseName={cycle.parentCourse?.name} exclude={onCourse} value={chosenEmployee} onChange={instructorId => onChange({ ...value, instructorId })} /></label>}
      {picksEmployee && <label>Hourly rate (EGP) *<input className="input-field" type="number" min="0" step="0.01" required value={value.hourlyRate ?? ''} onChange={e => onChange({ ...value, hourlyRate: e.target.value })} /><RateSuggestion suggestion={suggestion} value={value.hourlyRate} onUse={hourlyRate => onChange({ ...value, hourlyRate })} /></label>}
      {request.type === 'CLOSE_HOURS' && <label>Close at (hours)<input className="input-field" type="number" min="0.25" step="0.25" value={value.hours ?? request.hours} onChange={e => onChange({ ...value, hours: e.target.value })} /></label>}
      {request.type === 'REMOVE' && <p className="muted">Accepting removes this employee from the course.</p>}
    </div>}
  </article>;
}

export default function CourseReviewDialog({ cycleId, onClose, onDone }) {
  const { nameOf } = useNames();
  const [data, setData] = useState(null), [error, setError] = useState(''), [employees, setEmployees] = useState([]);
  const [course, setCourse] = useState('later'), [editing, setEditing] = useState(false), [form, setForm] = useState(null);
  const [choices, setChoices] = useState({}), [reason, setReason] = useState(''), [saving, setSaving] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    let alive = true;
    Promise.all([axios.get('/reviews/' + cycleId), axios.get('/instructors', { params: { picker: 1 } })])
      .then(([review, people]) => {
        if (!alive) return;
        setData(review.data);
        setEmployees(people.data);
        setForm(formOf(review.data.cycle));
        setCourse(review.data.newCycle ? 'approve' : 'later');
        setChoices(Object.fromEntries(review.data.requests.map(r => [r.id, { decision: 'approve' }])));
      })
      .catch(e => alive && setError(e.response?.data?.error || 'This review could not be opened.'));
    return () => { alive = false; };
  }, [cycleId]);
  // What the reviewer changed on the course, in the answer's words.
  const changed = useMemo(() => {
    if (!data || !form) return [];
    const before = formOf(data.cycle);
    return [...new Set(FIELDS.filter(([key]) => String(form[key]) !== String(before[key])).map(([, label]) => label))];
  }, [data, form]);
  const setAll = decision => { if (data.newCycle) setCourse(decision); setChoices(old => Object.fromEntries(Object.keys(old).map(id => [id, { ...old[id], decision }]))); };
  const rejecting = data?.newCycle && course === 'reject';
  async function save() {
    if (busy.current) return;
    for (const r of data.requests) {
      const c = choices[r.id];
      if (!rejecting && c.decision === 'approve' && ['ASSIGN', 'REPLACE'].includes(r.type) && (c.hourlyRate === undefined || c.hourlyRate === '' || Number(c.hourlyRate) < 0))
        return toast.error(`Enter the hourly rate for: ${r.label}`);
    }
    busy.current = true; setSaving(true);
    try {
      // Changes to the course are saved first, with the normal edit, then everything is decided together.
      if (changed.length && !rejecting) {
        const c = data.cycle;
        await axios.put('/cycles/' + c.id, {
          ...form,
          cycleNumber: form.cycleNumber,
          branch: c.branch,
          startDate: form.startDate || null,
          endDate: form.endDate || null,
          totalHours: form.totalHours === '' ? null : form.totalHours,
          courseFee: form.courseFee || 0
        });
      }
      const { data: result } = await axios.post('/reviews/' + data.cycle.id, {
        course: { decision: data.newCycle ? course : 'later', edited: rejecting ? [] : changed },
        requests: Object.fromEntries(Object.entries(choices).map(([id, c]) => [id, { decision: rejecting ? 'reject' : c.decision, instructorId: c.instructorId, hourlyRate: c.hourlyRate, hours: c.hours }])),
        reason
      });
      toast.success(result.waiting ? `${result.message} ${result.waiting} still waiting.` : result.message);
      window.dispatchEvent(new Event('notifications-updated'));
      window.dispatchEvent(new Event('assignments-updated'));
      onDone?.();
      onClose();
    } catch (e) {
      toast.error(e.response?.data?.error || 'The decisions could not be saved.');
    } finally { busy.current = false; setSaving(false); }
  }
  const nothing = data && !data.newCycle && !data.requests.length;
  const cycle = data?.cycle;
  return <Dialog title="Course review" onClose={saving ? () => {} : onClose}>
    <div className="modal-content card approval-dialog course-review">
      <header className="approval-heading"><span className="approval-heading-icon"><ClipboardCheck size={23} /></span><div><span className="approval-eyebrow">COURSE REVIEW</span><h2>{cycle ? <>{cycle.name}<PrivateBadge record={{ ...cycle, isPrivate: cycle.parentCourse?.isPrivate }} /></> : 'Loading…'}</h2></div><button type="button" className="icon-button" aria-label="Close" disabled={saving} onClick={onClose}><X size={19} /></button></header>
      {error ? <p className="alert-error" role="alert">{error}</p> : !data ? <div className="loading-state" role="status"><span className="loading-spinner" />Loading the review…</div> : nothing ? <div className="empty-state"><Check size={26} /><h3>Nothing is waiting on this course</h3><p>It was decided or withdrawn already.</p></div> : <>
        <div className="review-summary"><span className="approval-branch" style={{ '--branch-color': getBranchColor(cycle.branch) }}>{cycle.branch}</span><span>{data.requests.length + (data.newCycle ? 1 : 0)} waiting</span><div className="review-all"><button type="button" className="text-button" onClick={() => setAll('approve')}>Accept all</button><button type="button" className="text-button danger" onClick={() => setAll('reject')}>Reject all</button></div></div>
        {data.newCycle && <article className={'review-item is-course is-' + course}>
          <header><span className="review-item-icon"><BookOpen size={16} /></span><div><strong>New course</strong><small>Created by {nameOf(data.creator?.username)} · starts {cycle.startDate ? new Date(cycle.startDate).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'UTC' }) : 'not set'}</small></div><Choice value={course} onChange={setCourse} /></header>
          {course === 'reject' && <p className="review-warning">Rejecting archives the course and rejects everything below.</p>}
          {course !== 'reject' && <>
            <button type="button" className="text-button review-edit-toggle" onClick={() => setEditing(v => !v)}><Pencil size={14} />{editing ? 'Hide details' : 'Check or change its details'}{changed.length > 0 && <span className="review-changed">Changed: {changed.join(', ')}</span>}</button>
            {/* The same fields, labels and order as the Create cycle form. */}
            {editing && <div className="review-course-form flex flex-col gap-4">
              <div><label className="input-label">Level</label><input type="number" min="1" step="1" className="input-field" value={form.cycleNumber} onChange={e => setForm(f => ({ ...f, cycleNumber: e.target.value }))} /></div>
              <div><label className="input-label">Branch</label><div className="input-field next-level-branch">{cycle.branch}<small>Branch mods' courses stay in their branch</small></div></div>
              <div><label className="input-label">Details / Description</label><textarea className="input-field min-h-[80px]" value={form.details} onChange={e => setForm(f => ({ ...f, details: e.target.value }))} /></div>
              <div className="flex gap-4">
                <div className="flex-1"><label className="input-label">Start Date *</label><DateInput className="input-field" value={form.startDate} onChange={e => setForm(f => ({ ...f, startDate: e.target.value }))} required /></div>
                <div className="flex-1"><label className="input-label">End Date</label><DateInput className="input-field" value={form.endDate} onChange={e => setForm(f => ({ ...f, endDate: e.target.value }))} /></div>
              </div>
              <CycleScheduleFields value={form} onChange={setForm} />
              <div className="flex gap-4">
                <div className="flex-1"><label className="input-label">Total Cycle Hours</label><input type="number" step="0.5" className="input-field" value={form.totalHours} onChange={e => setForm(f => ({ ...f, totalHours: e.target.value }))} /></div>
                <div className="flex-1"><label className="input-label">Tuition Fee (EGP)</label><input type="number" step="100" min="0" className="input-field" value={form.courseFee} onChange={e => setForm(f => ({ ...f, courseFee: e.target.value }))} /></div>
              </div>
            </div>}
          </>}
        </article>}
        {data.requests.map(r => <RequestRow key={r.id} request={r} cycle={cycle} employees={employees} value={choices[r.id] || { decision: 'later' }} forced={rejecting ? 'reject' : null} onChange={value => setChoices(old => ({ ...old, [r.id]: value }))} />)}
        <label className="review-reason">Note to whoever asked · optional<textarea className="input-field" maxLength={500} value={reason} placeholder="e.g. Use Room 4 instead" onChange={e => setReason(e.target.value)} /></label>
        <footer className="approval-actions"><button type="button" className="btn-secondary" disabled={saving} onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={saving} onClick={save}><Check size={16} />{saving ? 'Saving…' : 'Save decisions'}</button></footer>
      </>}
    </div>
  </Dialog>;
}
