import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, m } from 'framer-motion';
import { SmoothRegion } from '../WorkspaceMotion';
import { Hourglass, ClipboardCheck, Plus, ArrowRight, UserX, RotateCcw, Wallet, ListPlus, X, Trash2, AlertTriangle, Phone } from 'lucide-react';
import { canSeePayroll } from '../../utils/access';
import Dialog from '../Dialog';
import PrivateBadge from '../PrivateBadge';
import CustomFilterDropdown from '../CustomFilterDropdown';
import PaymentFields from '../PaymentFields';
import { money, initials } from '../WorkspaceUI';
import { useNames } from '../../context/NamesContext';
import { getBranchColor } from '../../utils/branchColors';
import { WaitingListDialog, PlaceInCourseDialog } from './PendingParts';
import '../../styles/_pending.scss';

// Students → Pending students: who waits for a course (grouped by course, branch and level) and who was tested but not
// placed (one list, by branch). Mods pick students from any groups and put them into a new or an existing course.
const day = d => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });
// Gentle motion: rows and groups fade and glide in and out; the list cross-fades between Pending and Dropped.
const ease = [0.22, 1, 0.36, 1];
const fade = { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0, transition: { duration: 0.2, ease } }, transition: { duration: 0.28, ease } };
// The same student cells as the Students tab.
function Who({ student }) {
  return <div className="student-info-cell"><span className="student-avatar">{initials(student.name)}</span><div className="student-name-block"><span className="student-name-text" dir="auto">{student.name}</span>{student.englishName && <span>{student.englishName}</span>}</div></div>;
}
function Contact({ student }) {
  return student.mobile ? <span className="student-contact-link"><Phone size={13} />{student.mobile}</span> : <span className="student-no-contact">No phone registered</span>;
}
const Act = ({ title, danger, onClick, children }) => <button type="button" className={'student-action-btn' + (danger ? ' is-danger' : '')} aria-label={title} title={title} onClick={onClick}>{children}</button>;
const levelName = w => `${w.parentCourse.name}${w.level != null ? ' ' + w.level : ''}`;

function Branch({ code }) {
  return <span className="pending-branch" style={{ '--branch-color': getBranchColor(code) }}>{code}</span>;
}

export default function PendingStudents({ user }) {
  const { nameOf } = useNames();
  const navigate = useNavigate();
  const [view, setView] = useState('pending'), [shown, setShown] = useState('pending'), [data, setData] = useState(null), [error, setError] = useState(''), [refresh, setRefresh] = useState(0);
  const [picked, setPicked] = useState([]), [dropping, setDropping] = useState(null), [paying, setPaying] = useState(null), [waitingFor, setWaitingFor] = useState(null), [placing, setPlacing] = useState(null), [umbrellaPick, setUmbrellaPick] = useState(null);
  const reload = useCallback(() => { setPicked([]); setRefresh(n => n + 1); }, []);
  useEffect(() => {
    let alive = true;
    setError('');
    axios.get('/pending', { params: { view: view === 'dropped' ? 'dropped' : undefined } })
      .then(({ data }) => { if (alive) { setData(data); setShown(view); } })
      .catch(e => alive && setError(e.response?.data?.error || 'Pending students could not be loaded.'));
    return () => { alive = false; };
  }, [view, refresh]);
  const canAct = data?.canAct, canPay = data?.canSeeMoney;
  const groups = useMemo(() => {
    const map = new Map();
    for (const w of data?.waiting || []) {
      const key = `${w.parentCourseId}|${w.branch}|${w.level ?? ''}`;
      if (!map.has(key)) map.set(key, { key, umbrella: w.parentCourse, branch: w.branch, level: w.level, rows: [] });
      map.get(key).rows.push(w);
    }
    return [...map.values()].sort((a, b) => a.umbrella.name.localeCompare(b.umbrella.name) || a.branch.localeCompare(b.branch) || (a.level ?? 0) - (b.level ?? 0));
  }, [data]);
  const tested = data?.tested || [];
  // Everything ticked, as items for placing: pending entries bring what they paid; tested students join unpaid.
  const items = [
    ...(data?.waiting || []).filter(w => picked.includes('p:' + w.id)).map(w => ({ key: 'p:' + w.id, pendingId: w.id, name: w.student.name, paid: w.payment?.status === 'HELD' ? w.payment.amount : 0, plan: w.plan, branch: w.branch, umbrellaId: w.parentCourseId, umbrellaName: w.parentCourse.name, level: w.level, fromCycle: w.fromCycle })),
    ...tested.filter(t => picked.includes('t:' + t.id)).map(t => ({ key: 't:' + t.id, testId: t.id, name: t.student.name, paid: 0, branch: t.branch }))
  ];
  const toggle = key => setPicked(p => (p.includes(key) ? p.filter(k => k !== key) : [...p, key]));
  const toggleAll = keys => setPicked(p => (keys.every(k => p.includes(k)) ? p.filter(k => !keys.includes(k)) : [...new Set([...p, ...keys])]));
  // One course, in one branch: the umbrella comes from the waiting students (or is asked for when only tested ones).
  function startPlacing(mode) {
    const branches = [...new Set(items.map(i => i.branch))];
    if (branches.length > 1) return toast.error('Pick students from one branch: a course runs in one branch.');
    const umbrellas = [...new Set(items.filter(i => i.umbrellaId).map(i => i.umbrellaId))];
    if (umbrellas.length > 1) return toast.error('Pick students waiting for one course (you can add tested students to them).');
    const go = umbrellaId => {
      if (mode === 'existing') return setPlacing({ umbrellaId, branch: branches[0] });
      const waiting = items.filter(i => i.level != null);
      const level = waiting.length ? Math.max(...waiting.map(i => i.level)) : '';
      // The earlier courses they came from: the new one can follow one of them, or start fresh.
      const from = [...new Map(items.filter(i => i.fromCycle).map(i => [i.fromCycle.id, i.fromCycle])).values()];
      const counts = from.map(f => [f, items.filter(i => i.fromCycle?.id === f.id).length]).sort((a, b) => b[1] - a[1]);
      navigate('/courses/' + umbrellaId, { state: { fromPending: { umbrellaId, branch: branches[0], level, items, linkOptions: counts.map(([f]) => f) } } });
    };
    if (umbrellas.length) go(umbrellas[0]);
    else setUmbrellaPick({ go });
  }
  async function act(url, body, done) {
    try { const { data: res } = await axios.post(url, body); toast.success(res.message); done?.(); reload(); }
    catch (e) { toast.error(e.response?.data?.error || 'That could not be saved.'); }
  }
  const money_ = w => !canPay ? null : w.payment ? <span className={'pending-money is-' + w.payment.status.toLowerCase()}><Wallet size={12} />{w.payment.status === 'REFUNDED' ? `Refunded ${money(w.payment.amount)} EGP` : w.payment.status === 'KEPT' ? `Kept ${money(w.payment.amount)} EGP` : `Paid ${money(w.payment.amount)} EGP`}</span> : <span className="pending-money is-later">{w.plan === 'EXEMPT' ? 'Exempt' : 'Pays later'}</span>;
  const dropped = shown === 'dropped';
  return <div className="pending-students">
    <div className="pending-subtabs" role="tablist">
      <button type="button" role="tab" aria-selected={!dropped} className={!dropped ? 'active' : ''} onClick={() => { setView('pending'); setPicked([]); }}><Hourglass size={14} />Pending</button>
      <button type="button" role="tab" aria-selected={dropped} className={dropped ? 'active' : ''} onClick={() => { setView('dropped'); setPicked([]); }}><UserX size={14} />Dropped</button>
    </div>
    <SmoothRegion transitionKey={error ? 'error' : !data ? 'loading' : shown}>{error ? <p className="alert-error" role="alert">{error}</p> : !data ? <div className="loading-state" role="status"><span className="loading-spinner" />Loading pending students…</div> : <>
      <AnimatePresence initial={false}>{canAct && !dropped && items.length > 0 && <m.div key="bar" className="pending-actions-wrap" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.25, ease }}><div className="pending-actions"><span><b>{items.length}</b> selected</span><button type="button" className="text-button" onClick={() => setPicked([])}>Clear</button><button type="button" className="btn-secondary" onClick={() => startPlacing('existing')}><ArrowRight size={15} />Add to existing course</button><button type="button" className="btn-primary" onClick={() => startPlacing('new')}><Plus size={15} />Create course</button></div></m.div>}</AnimatePresence>

      <section className="pending-section">
        <h3><Hourglass size={17} />{dropped ? 'Dropped while waiting for a course' : 'Pending for a course'}<span>{data.waiting.length}</span></h3>
        <AnimatePresence initial={false} mode="popLayout">{!groups.length ? <m.p key="empty" {...fade} className="muted pending-empty">{dropped ? 'Nobody dropped.' : 'Nobody is waiting for a course. Use “Add to waiting list” on a student, or “Register for next level” on a finished course in their details.'}</m.p> : groups.map(g => {
          const keys = g.rows.map(w => 'p:' + w.id);
          return <m.div key={g.key} {...fade} className="pending-block">
            <div className="pending-block-head">{canAct && !dropped && <input type="checkbox" aria-label={`Select everyone waiting for ${levelName(g.rows[0])}`} checked={keys.every(k => picked.includes(k))} onChange={() => toggleAll(keys)} />}<strong>{levelName(g.rows[0])}</strong><PrivateBadge record={g.umbrella} /><Branch code={g.branch} /><span className="pending-count">{g.rows.length} waiting</span></div>
            <div className="students-card"><div className="overflow-x-auto"><table className="students-table pending-table">
              <thead><tr>{canAct && !dropped && <th className="select-column" />}<th>Student</th><th>Registration ID</th><th>Contact</th><th>Waiting for</th>{canPay && <th>Payment</th>}<th>{dropped ? 'Dropped' : 'Added'}</th>{canAct && <th className="students-presentation-24">Actions</th>}</tr></thead>
              <tbody><AnimatePresence initial={false}>{g.rows.map(w => <m.tr key={w.id} {...fade}>
                {canAct && !dropped && <td className="select-column"><input type="checkbox" aria-label={'Select ' + w.student.name} checked={picked.includes('p:' + w.id)} onChange={() => toggle('p:' + w.id)} /></td>}
                <td><Who student={w.student} /></td>
                <td><span className="student-reg-badge">{w.student.registrationNumber || 'Not issued'}</span></td>
                <td><Contact student={w.student} /></td>
                <td><span className="pending-why">{w.kind === 'NEXT_LEVEL' ? `Next level after ${w.fromCycle?.name || 'their course'}` : w.placementTestId ? 'After a placement test' : 'Waiting list'}{w.note && <small dir="auto">{w.note}</small>}</span></td>
                {canPay && <td>{money_(w)}</td>}
                <td><span className="muted">{dropped ? <>{w.droppedAt ? day(w.droppedAt) : ''} · {nameOf(w.droppedBy)}{w.dropReason && <small className="pending-reason">{w.dropReason}</small>}</> : <>{day(w.createdAt)} · {nameOf(w.createdBy)}</>}</span></td>
                {canAct && <td><div className="student-actions-cell">{dropped
                  ? <><Act title="Restore to pending" onClick={() => act(`/pending/${w.id}/restore`)}><RotateCcw size={15} /></Act><Act danger title="Delete permanently" onClick={() => setDropping({ kind: 'pending', row: w, mode: 'delete' })}><Trash2 size={15} /></Act></>
                  : <>{canPay && w.plan === 'LATER' && <Act title="Record payment" onClick={() => setPaying(w)}><Wallet size={15} /></Act>}<Act title="Drop (kept, can be restored)" onClick={() => setDropping({ kind: 'pending', row: w, mode: 'drop' })}><UserX size={15} /></Act><Act danger title="Delete permanently" onClick={() => setDropping({ kind: 'pending', row: w, mode: 'delete' })}><Trash2 size={15} /></Act></>}</div></td>}
              </m.tr>)}</AnimatePresence></tbody>
            </table></div></div>
          </m.div>;
        })}</AnimatePresence>
      </section>

      <section className="pending-section">
        <h3><ClipboardCheck size={17} />{dropped ? 'Dropped after a test' : 'Pending after a test'}<span>{tested.length}</span></h3>
        {!tested.length ? <p className="muted pending-empty">{dropped ? 'Nobody dropped.' : 'Everyone tested is placed or waiting for a course.'}</p> : <div className="pending-block">
          <div className="pending-block-head">{canAct && !dropped && <input type="checkbox" aria-label="Select all tested students" checked={tested.every(t => picked.includes('t:' + t.id))} onChange={() => toggleAll(tested.map(t => 't:' + t.id))} />}<strong>Tested, not placed</strong><span className="pending-count">by branch</span></div>
          <div className="students-card"><div className="overflow-x-auto"><table className="students-table pending-table">
            <thead><tr>{canAct && !dropped && <th className="select-column" />}<th>Student</th><th>Registration ID</th><th>Contact</th><th>Test result</th><th>{dropped ? 'Dropped' : 'Tested'}</th>{canAct && <th className="students-presentation-24">Actions</th>}</tr></thead>
            <tbody><AnimatePresence initial={false}>{tested.map(t => <m.tr key={t.id} {...fade}>
              {canAct && !dropped && <td className="select-column"><input type="checkbox" aria-label={'Select ' + t.student.name} checked={picked.includes('t:' + t.id)} onChange={() => toggle('t:' + t.id)} /></td>}
              <td><Who student={t.student} /></td>
              <td><span className="student-reg-badge">{t.student.registrationNumber || 'Not issued'}</span></td>
              <td><Contact student={t.student} /></td>
              <td><span className="pending-why"><span><Branch code={t.branch} /> Score <b>{t.score}/55</b></span><small className="pending-suggested">Suggested {t.level}{t.purpose ? ' · ' + t.purpose : ''}</small></span></td>
              <td><span className="muted">{dropped ? <>{nameOf(t.droppedBy)}{t.dropReason && <small className="pending-reason">{t.dropReason}</small>}</> : day(t.testedAt)}</span></td>
              {canAct && <td><div className="student-actions-cell">{dropped
                ? <><Act title="Restore to pending" onClick={() => act(`/pending/tests/${t.id}/restore`)}><RotateCcw size={15} /></Act>{canSeePayroll(user) && <Act danger title="Delete the test permanently" onClick={() => setDropping({ kind: 'test', row: t, mode: 'delete' })}><Trash2 size={15} /></Act>}</>
                : <><Act title="Add to waiting list" onClick={() => setWaitingFor(t)}><ListPlus size={15} /></Act><Act title="Drop (kept, can be restored)" onClick={() => setDropping({ kind: 'test', row: t, mode: 'drop' })}><UserX size={15} /></Act>{canSeePayroll(user) && <Act danger title="Delete the test permanently" onClick={() => setDropping({ kind: 'test', row: t, mode: 'delete' })}><Trash2 size={15} /></Act>}</>}</div></td>}
            </m.tr>)}</AnimatePresence></tbody>
          </table></div></div>
        </div>}
      </section>
    </>}</SmoothRegion>

    <AnimatePresence>{dropping && <DropDialog key="drop" target={dropping} canDeleteTests={canSeePayroll(user)} onClose={() => setDropping(null)} onSaved={reload} />}</AnimatePresence>
    <AnimatePresence>{paying && <PayDialog key="pay" row={paying} onClose={() => setPaying(null)} onSaved={reload} />}</AnimatePresence>
    <AnimatePresence>{waitingFor && <WaitingListDialog key="wait" student={waitingFor.student} test={waitingFor} canPay={canPay} defaults={{ branch: waitingFor.branch, levelName: waitingFor.level }} onClose={() => setWaitingFor(null)} onSaved={reload} />}</AnimatePresence>
    <AnimatePresence>{placing && <PlaceInCourseDialog key="place" items={items} umbrellaId={placing.umbrellaId} branch={placing.branch} onClose={() => setPlacing(null)} onDone={reload} />}</AnimatePresence>
    <AnimatePresence>{umbrellaPick && <UmbrellaDialog key="umbrella" onPick={id => { const { go } = umbrellaPick; setUmbrellaPick(null); go(id); }} onClose={() => setUmbrellaPick(null)} />}</AnimatePresence>
  </div>;
}

// Remove a student from pending: Drop (kept in Dropped, can be restored) or Delete permanently (added by mistake: the
// waiting entry, or for a tested student the test itself, is gone for good; the student record stays).
function DropDialog({ target, canDeleteTests, onClose, onSaved }) {
  const { row, kind } = target;
  const paid = kind === 'pending' && row.payment?.status === 'HELD' ? row.payment : null;
  const canDelete = kind === 'pending' || canDeleteTests;
  const [mode, setMode] = useState(target.mode || 'drop'), [reason, setReason] = useState(''), [refund, setRefund] = useState(null), [sure, setSure] = useState(false), [busy, setBusy] = useState(false);
  const deleting = mode === 'delete';
  async function save(e) {
    e.preventDefault(); setBusy(true);
    try {
      const { data } = deleting
        ? await axios.delete(kind === 'test' ? `/placements/${row.id}` : `/pending/${row.id}`, { data: { confirm: true } })
        : await axios.post(kind === 'test' ? `/pending/tests/${row.id}/drop` : `/pending/${row.id}/drop`, { reason, ...(paid ? { refund } : {}) });
      toast.success(data.message); onSaved(); onClose();
    } catch (err) { toast.error(err.response?.data?.error || 'That could not be saved.'); }
    finally { setBusy(false); }
  }
  return <Dialog title={deleting ? 'Delete permanently' : 'Remove from pending'} onClose={busy ? () => {} : onClose}>
    <form className="modal-content card pending-dialog" onSubmit={save}>
      <h3>{deleting ? <Trash2 size={18} /> : <UserX size={18} />}Remove <span dir="auto">{row.student.name}</span></h3>
      {canDelete && !target.mode && <div className="pending-remove-choice" role="radiogroup">
        <button type="button" role="radio" aria-checked={!deleting} className={!deleting ? 'active' : ''} onClick={() => setMode('drop')}><strong><UserX size={15} />Drop</strong><span>Out of pending, kept in Dropped. Can be restored.</span></button>
        <button type="button" role="radio" aria-checked={deleting} className={'is-danger' + (deleting ? ' active' : '')} onClick={() => setMode('delete')}><strong><Trash2 size={15} />Delete permanently</strong><span>Added by mistake. Gone for good.</span></button>
      </div>}
      {deleting ? <div className="pending-delete-warning" role="alert">
        <AlertTriangle size={18} />
        <div><strong>This cannot be undone.</strong><p>{kind === 'test' ? 'The placement test is deleted for good (score, level and all). ' : 'The waiting entry is deleted for good, and it will not appear in Dropped. '}{paid ? `The ${money(paid.amount)} EGP paid for it is deleted too. ` : ''}The student record stays.</p></div>
      </div> : <>
        <p className="muted">They leave pending and go to Dropped. Nothing is deleted{kind === 'test' ? ', the test stays' : ''}, and they can be restored.</p>
        {paid && <fieldset className="pending-refund"><legend>They paid {money(paid.amount)} EGP while waiting</legend>
          <label><input type="radio" name="refund" required checked={refund === true} onChange={() => setRefund(true)} />Refunded: the money is given back</label>
          <label><input type="radio" name="refund" required checked={refund === false} onChange={() => setRefund(false)} />Kept: it counts as income in the month it was paid</label>
        </fieldset>}
        <label className="pending-note">Reason · optional<input className="input-field" maxLength={300} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Moved to another city" /></label>
      </>}
      {deleting && <label className="pending-sure"><input type="checkbox" checked={sure} onChange={e => setSure(e.target.checked)} />I understand this is permanent</label>}
      <div className="payment-entry-actions"><button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button><button className="btn-primary btn-danger-solid" disabled={busy || (deleting ? !sure : paid && refund === null)}>{busy ? 'Saving…' : deleting ? 'Delete permanently' : 'Drop'}</button></div>
    </form>
  </Dialog>;
}

// A "pay later" student pays while still waiting.
function PayDialog({ row, onClose, onSaved }) {
  const [form, setForm] = useState({ amount: '', paymentMethod: 'UNSPECIFIED', receiptNumber: '' }), [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault(); setBusy(true);
    try { const { data } = await axios.post(`/pending/${row.id}/pay`, form); toast.success(data.message); onSaved(); onClose(); }
    catch (err) { toast.error(err.response?.data?.error || 'The payment could not be saved.'); }
    finally { setBusy(false); }
  }
  return <Dialog title="Record payment" onClose={busy ? () => {} : onClose}>
    <form className="modal-content card pending-dialog" onSubmit={save}>
      <h3><Wallet size={18} />Payment from <span dir="auto">{row.student.name}</span></h3>
      <p className="muted">For {levelName(row)} in {row.branch}. It counts in income once the course starts.</p>
      <label>Amount paid (EGP) *<input className="input-field" type="number" min="1" step="0.01" required value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} /></label>
      <PaymentFields prefix="pending-pay" value={form} onChange={setForm} />
      <div className="payment-entry-actions"><button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save payment'}</button></div>
    </form>
  </Dialog>;
}

// Only tested students picked: which course to create or add them to.
function UmbrellaDialog({ onPick, onClose }) {
  const [list, setList] = useState([]), [value, setValue] = useState('');
  useEffect(() => { axios.get('/courses').then(({ data }) => setList((data.rows || data).filter(c => !c.archivedAt))).catch(() => {}); }, []);
  return <Dialog title="Which course?" onClose={onClose}>
    <div className="modal-content card pending-dialog">
      <h3>Which course are they joining?<button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={18} /></button></h3>
      <CustomFilterDropdown searchable allowClear={false} value={value} onChange={setValue} options={list.map(u => ({ value: u.id, label: `${u.name}${u.isPrivate ? ' · Private' : ''}` }))} placeholder="Choose the course" />
      <div className="payment-entry-actions"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={!value} onClick={() => onPick(value)}>Continue</button></div>
    </div>
  </Dialog>;
}
