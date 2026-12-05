import { useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { ListPlus, ArrowRight } from 'lucide-react';
import Dialog from '../Dialog';
import CustomFilterDropdown from '../CustomFilterDropdown';
import PaymentFields from '../PaymentFields';
import { money } from '../WorkspaceUI';
import { BRANCH_OPTIONS } from '../../Constants';
import { allowsNoLevel } from '../../utils/levels';
import '../../styles/_pending.scss';

// Shared pieces of pending students: the tuition choice when someone joins a course, the "add to waiting list" window
// (also "register for next level") and the "add to an existing course" window.

// One pending student's tuition when they join a course whose fee is `fee`. Paid the whole fee: nothing to choose.
// Otherwise (paid less, or will pay later) the mod picks full (the rest is still owed), discounted or exempt.
export const needsChoice = (item, fee) => item.pendingId && item.plan !== 'EXEMPT' && Number(item.paid || 0) !== Number(fee || 0);
export function TuitionChoice({ item, fee, value, onChange }) {
  if (!needsChoice(item, fee)) return <small className="pending-terms-note">{item.plan === 'EXEMPT' ? 'Exempt' : item.testId ? 'Pays the usual way' : 'Paid in full'}</small>;
  const paid = Number(item.paid || 0);
  return <span className="pending-terms">
    <small>{paid ? `Paid ${money(paid)} of ${money(fee)} EGP` : 'Not paid yet'}</small>
    <select className="input-field" required value={value?.tuitionType || ''} onChange={e => onChange({ ...value, tuitionType: e.target.value })}>
      <option value="" disabled>Choose…</option>
      <option value="FULL">{paid ? 'Full: still owes the rest' : 'Full: pays the fee'}</option>
      <option value="DISCOUNTED">{paid ? `Discounted to ${money(paid)} EGP` : 'Discounted'}</option>
      {!paid && <option value="EXEMPT">Exempt</option>}
    </select>
    {value?.tuitionType === 'DISCOUNTED' && !paid && <input className="input-field" type="number" min="1" step="0.01" required placeholder="Fee (EGP)" value={value.customFee || ''} onChange={e => onChange({ ...value, customFee: e.target.value })} />}
  </span>;
}

// Money paid while waiting (mods only): paid with method and receipt, exempt, or pay later.
function PlanFields({ value, onChange }) {
  return <fieldset className="pending-plan">
    <legend>Payment</legend>
    <div className="pending-plan-options" role="radiogroup">{[['PAID', 'Paid'], ['LATER', 'Pay later'], ['EXEMPT', 'Exempt']].map(([key, label]) => <button key={key} type="button" role="radio" aria-checked={value.plan === key} className={value.plan === key ? 'active' : ''} onClick={() => onChange({ ...value, plan: key })}>{label}</button>)}</div>
    {value.plan === 'PAID' && <div className="pending-plan-paid"><label>Amount paid (EGP) *<input className="input-field" type="number" min="1" step="0.01" required value={value.amount || ''} onChange={e => onChange({ ...value, amount: e.target.value })} /></label><PaymentFields prefix="pending" value={value} onChange={onChange} /></div>}
    <small className="muted">{value.plan === 'PAID' ? 'Counted in income once the course starts.' : value.plan === 'LATER' ? 'They pay when the course starts (or record it later here).' : 'No tuition for this student.'}</small>
  </fieldset>;
}

// Adds a student to a waiting list, or registers them for the next level of a finished course (fromCycle).
export function WaitingListDialog({ student, fromCycle, test, canPay, defaults = {}, onClose, onSaved }) {
  const [umbrellas, setUmbrellas] = useState([]);
  const [form, setForm] = useState({ parentCourseId: defaults.parentCourseId || '', branch: defaults.branch || '', level: defaults.level ?? '', note: '', plan: 'LATER', paymentMethod: 'UNSPECIFIED', receiptNumber: '' });
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    if (fromCycle) return;
    axios.get('/courses').then(({ data }) => {
      const list = (data.rows || data).filter(c => !c.archivedAt);
      setUmbrellas(list);
      // A tested student's recommended level picks the course (a suggestion only).
      if (!defaults.parentCourseId && defaults.levelName) {
        const match = list.find(c => c.name.toUpperCase() === String(defaults.levelName).toUpperCase());
        if (match) setForm(f => ({ ...f, parentCourseId: match.id }));
      }
    }).catch(() => {});
  }, [fromCycle]); // eslint-disable-line react-hooks/exhaustive-deps
  const umbrella = umbrellas.find(u => u.id === form.parentCourseId);
  const branches = umbrella ? BRANCH_OPTIONS.filter(o => (umbrella.allowedBranches || []).includes(o.value)) : BRANCH_OPTIONS;
  async function save(e) {
    e.preventDefault(); setError('');
    setBusy(true);
    try {
      const body = { studentId: student.id, note: form.note, ...(test ? { placementTestId: test.id } : {}), ...(canPay ? { plan: form.plan, amount: form.amount, paymentMethod: form.paymentMethod, receiptNumber: form.receiptNumber } : {}) };
      const { data } = await axios.post('/pending', fromCycle ? { ...body, fromCycleId: fromCycle.id } : { ...body, parentCourseId: form.parentCourseId, branch: form.branch, level: form.level === '' ? null : form.level });
      toast.success(data.message);
      onSaved?.();
      onClose();
    } catch (err) { setError(err.response?.data?.error || 'The student could not be added.'); }
    finally { setBusy(false); }
  }
  return <Dialog title={fromCycle ? 'Register for next level' : 'Add to waiting list'} onClose={busy ? () => {} : onClose}>
    <form className="modal-content card pending-dialog" onSubmit={save}>
      <h3><ListPlus size={18} />{fromCycle ? 'Register for next level' : 'Add to waiting list'}</h3>
      <p className="muted"><b dir="auto">{student.name}</b>{fromCycle ? ` waits for the level after ${fromCycle.name}, in the same branch.` : ' waits for this course in Students → Pending students.'}</p>
      {!fromCycle && <div className="pending-fields">
        <label>Course *<CustomFilterDropdown searchable allowClear={false} required value={form.parentCourseId} onChange={v => setForm(f => ({ ...f, parentCourseId: v }))} options={umbrellas.map(u => ({ value: u.id, label: `${u.name}${u.isPrivate ? ' · Private' : ''}` }))} placeholder="Choose the course" /></label>
        <label>Branch *<CustomFilterDropdown allowClear={false} required value={form.branch} onChange={v => setForm(f => ({ ...f, branch: v }))} options={branches} placeholder="Choose the branch" /></label>
        <label>Level{allowsNoLevel(umbrella?.name) ? ' (none for this course)' : ' *'}<input className="input-field" type="number" min="1" step="1" required={!allowsNoLevel(umbrella?.name)} value={form.level} onChange={e => setForm(f => ({ ...f, level: e.target.value }))} /></label>
        {defaults.levelName && <small className="muted pending-hint">Recommended by the test: {defaults.levelName}. Any course or level can be chosen.</small>}
      </div>}
      <label className="pending-note">Note · optional<input className="input-field" maxLength={300} value={form.note} placeholder="e.g. Evenings only" onChange={e => setForm(f => ({ ...f, note: e.target.value }))} /></label>
      {canPay ? <PlanFields value={form} onChange={setForm} /> : <p className="muted">A mod records the payment later.</p>}
      {error && <p className="alert-error" role="alert">{error}</p>}
      <div className="payment-entry-actions"><button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : fromCycle ? 'Register' : 'Add to waiting list'}</button></div>
    </form>
  </Dialog>;
}

// Puts chosen pending students into an existing open course of the umbrella and branch.
export function PlaceInCourseDialog({ items, umbrellaId, branch, onClose, onDone }) {
  const [courses, setCourses] = useState(null), [cycleId, setCycleId] = useState(''), [choices, setChoices] = useState({}), [busy, setBusy] = useState(false);
  useEffect(() => {
    axios.get('/cycles', { params: { parentCourseId: umbrellaId || undefined, branch, status: 'active', pageSize: 100 } })
      .then(({ data }) => setCourses(data.rows || [])).catch(() => setCourses([]));
  }, [umbrellaId, branch]);
  const course = courses?.find(c => c.id === cycleId);
  async function save(e) {
    e.preventDefault(); setBusy(true);
    try {
      const { data } = await axios.post('/pending/place', { cycleId, items: items.map(i => ({ ...(i.pendingId ? { pendingId: i.pendingId } : { testId: i.testId }), ...(choices[i.key] || {}) })) });
      toast.success(data.message);
      onDone?.();
      onClose();
    } catch (err) { toast.error(err.response?.data?.error || 'The students could not be placed.'); }
    finally { setBusy(false); }
  }
  return <Dialog title="Add to an existing course" onClose={busy ? () => {} : onClose}>
    <form className="modal-content card pending-dialog" onSubmit={save}>
      <h3><ArrowRight size={18} />Add {items.length} {items.length === 1 ? 'student' : 'students'} to a course</h3>
      <label>Course *<CustomFilterDropdown searchable allowClear={false} required value={cycleId} onChange={setCycleId} options={(courses || []).map(c => ({ value: c.id, label: `${c.name} · ${c.branch}` }))} placeholder={courses === null ? 'Loading…' : courses.length ? 'Choose a running course' : `No running courses in ${branch}`} /></label>
      {course && <ul className="pending-place-list">{items.map(i => <li key={i.key}><span dir="auto">{i.name}</span><TuitionChoice item={i} fee={course.courseFee} value={choices[i.key]} onChange={v => setChoices(c => ({ ...c, [i.key]: v }))} /></li>)}</ul>}
      <div className="payment-entry-actions"><button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !cycleId}>{busy ? 'Placing…' : 'Add to course'}</button></div>
    </form>
  </Dialog>;
}
