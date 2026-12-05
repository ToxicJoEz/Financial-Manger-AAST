import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { Check, X, Lock, ChevronLeft, ChevronRight, ChevronDown, LogOut, CalendarDays, Clock3, MapPin, Users, Phone, StickyNote, BookOpen, Hourglass, KeyRound, RefreshCw, ClipboardList, Send, UserX } from 'lucide-react';
import { AuthContext } from '../context/AuthContext';
import { fullName } from '../utils/people';
import { getBranchColor } from '../utils/branchColors';
import { classTimeLabel } from '../components/CycleScheduleFields';
import '../styles/_myCourses.scss';

// Instructor accounts: their own courses (active and completed) and today's attendance. Built for phones first.
const shortDate = (value, timeZone = 'UTC') => (value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone }) : '—');
// "11 Nov – 30 Nov 2026" (the year once when both dates share it), so the range fits on one line.
const dateRange = (from, to) => {
  if (!from || !to) return `${shortDate(from)} – ${shortDate(to)}`;
  const a = new Date(from), b = new Date(to);
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return `${shortDate(from)} – ${shortDate(to)}`;
  const dm = d => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${dm(a)} – ${dm(b)} ${b.getUTCFullYear()}`;
};
// The first letter of the student's name for their badge (one letter reads cleanly in Arabic and English).
const initialsOf = name => String(name || '').trim().charAt(0).toUpperCase() || '?';
// "2 hours", "1 h 45 min" or "45 min", for the edit window and its countdown.
const hoursText = minutes => {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} hour${h === 1 ? '' : 's'}`;
};
const dayLabel = day => new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const dayShort = day => new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

// Instructors set their own password: the current one, then the new one twice.
function PasswordSheet({ onClose }) {
  const [form, setForm] = useState({ current: '', next: '', again: '' }), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const save = async e => {
    e.preventDefault();
    if (form.next.length < 8) return setError('Use at least 8 characters for the new password.');
    if (form.next !== form.again) return setError('The two new passwords are not the same.');
    setSaving(true); setError('');
    try {
      await axios.put('/users/profile', { currentPassword: form.current, newPassword: form.next });
      toast.success('Password changed');
      onClose();
    } catch (err) {
      setError(err.response?.data?.error || err.response?.data?.message || 'The password could not be changed.');
    } finally { setSaving(false); }
  };
  const field = (key, label, auto) => <label className="my-field"><span>{label}</span><input type="password" autoComplete={auto} value={form[key]} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))} required /></label>;
  return <div className="my-sheet-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
    <form className="my-sheet" role="dialog" aria-modal="true" aria-label="Change password" onSubmit={save}>
      <h2>Change password</h2>
      <p>Use something only you know.</p>
      {field('current', 'Current password', 'current-password')}
      {field('next', 'New password (at least 8 characters)', 'new-password')}
      {field('again', 'New password again', 'new-password')}
      {error && <p className="my-error" role="alert">{error}</p>}
      <div className="my-sheet-actions"><button type="button" className="my-btn-ghost" disabled={saving} onClick={onClose}>Cancel</button><button className="my-btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save password'}</button></div>
    </form>
  </div>;
}

function Shell({ children, back }) {
  const { user, logout } = useContext(AuthContext);
  const navigate = useNavigate();
  const [password, setPassword] = useState(false);
  return <div className="my-shell">
    <header className="my-top">
      {back ? <Link to="/my-courses" className="my-back" aria-label="Back to my courses"><ChevronLeft size={22} /></Link> : <span className="my-brand">AAST<small>Courses</small></span>}
      <div className="my-who"><strong>{fullName(user)}</strong><small>Instructor</small></div>
      <button type="button" className="my-signout" aria-label="Change password" title="Change password" onClick={() => setPassword(true)}><KeyRound size={18} /></button>
      <button type="button" className="my-signout" aria-label="Sign out" title="Sign out" onClick={async () => { try { await logout(); } finally { navigate('/login'); } }}><LogOut size={19} /></button>
    </header>
    <main className="my-main"><div className={'my-page' + (back ? ' from-right' : '')}>{children}</div></main>
    {password && <PasswordSheet onClose={() => setPassword(false)} />}
  </div>;
}

// One course as a card: a dark header with the name and tags, then the key facts in a calm 2 x 2 grid. The list
// and the course page use the same card, so opening a course feels like the card opening up.
const Fact = ({ icon: Icon, tone, label, value }) => <div className={'my-fact tone-' + tone}><Icon size={16} aria-hidden="true" /><div><small>{label}</small><b>{value}</b></div></div>;
function CourseCard({ cycle, students, to, children, heading = 'h2' }) {
  const Title = heading;
  const body = <>
    <div className="my-card-top">
      <div className="my-card-title"><Title>{cycle.name}</Title>{to && <ChevronRight size={20} aria-hidden="true" />}</div>
      <div className="my-tags">
        <span className="my-branch" style={{ '--branch-color': getBranchColor(cycle.branch) }}>{cycle.branch}</span>
        <span className={'my-kind ' + (cycle.parentCourse?.isPrivate ? 'is-private' : 'is-group')}>{cycle.parentCourse?.isPrivate ? 'Private' : 'Group'}</span>
        {cycle.isOnline && <span className="my-kind is-online">Online</span>}
        {cycle.parentCourse?.name && <span className="my-umbrella">{cycle.parentCourse.name}</span>}
      </div>
    </div>
    <div className="my-card-body">
      <div className="my-facts">
        <Fact icon={CalendarDays} tone="blue" label="Dates" value={dateRange(cycle.startDate, cycle.endDate)} />
        <Fact icon={Clock3} tone="violet" label="Class time" value={classTimeLabel(cycle) || 'Not set'} />
        <Fact icon={MapPin} tone="amber" label="Room" value={cycle.isOnline ? '—' : cycle.venue || 'Not set'} />
        <Fact icon={Users} tone="teal" label="Students" value={students} />
      </div>
      {children}
    </div>
  </>;
  return to ? <Link to={to} className="my-card">{body}</Link> : <section className="my-card is-static">{body}</section>;
}

// "A new course you teach" notes, until dismissed. Kept short, like the rest of the phone app.
function NewCourseNotes() {
  const [notes, setNotes] = useState([]);
  useEffect(() => {
    axios.get('/notifications/history', { params: { action: 'NEW_COURSE', unread: true } }).then(({ data }) => setNotes(data.items || [])).catch(() => {});
  }, []);
  const dismiss = id => { setNotes(list => list.filter(n => n.id !== id)); axios.put(`/notifications/${id}/read`).catch(() => {}); };
  if (!notes.length) return null;
  return <ul className="my-notes" aria-label="New courses">{notes.map(n => <li key={n.id}>
    <BookOpen size={17} aria-hidden="true" /><span><strong dir="auto">{n.title.replace(/^New course: /, '')}</strong><small>{new DOMParser().parseFromString(n.message, 'text/html').body.textContent}</small></span>
    <button type="button" aria-label="Dismiss" onClick={() => dismiss(n.id)}><X size={16} /></button>
  </li>)}</ul>;
}

function CourseList() {
  const [data, setData] = useState(null), [error, setError] = useState('');
  const [tab, setTab] = useState(() => { try { return sessionStorage.getItem('my-courses-tab') || 'active'; } catch { return 'active'; } });
  useEffect(() => {
    axios.get('/my/courses').then(({ data }) => setData(data)).catch(e => setError(e.response?.data?.error || 'Your courses could not be loaded.'));
  }, []);
  const choose = value => { setTab(value); try { sessionStorage.setItem('my-courses-tab', value); } catch { /* private mode */ } };
  const list = data?.[tab] || [];
  return <Shell>
    <h1 className="my-title">My courses</h1>
    <NewCourseNotes />
    <div className="my-tabs" role="tablist" aria-label="Courses" data-active={tab}>
      <span className="my-tabs-glide" aria-hidden="true" />
      {[['active', 'Active'], ['completed', 'Completed']].map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? 'active' : ''} onClick={() => choose(value)}>{label}<span>{data ? data[value].length : '…'}</span></button>)}
    </div>
    {error ? <p className="my-error" role="alert">{error}</p> : !data ? <div className="my-skeleton" aria-label="Loading your courses"><span /><span /></div> : <div key={tab} className="my-tab-panel">{!list.length ? <div className="my-empty"><BookOpen size={28} /><p>{tab === 'active' ? 'You have no active courses right now.' : 'No completed courses yet.'}</p></div> :
      <ul className="my-list">{list.map((c, i) => <li key={c.id} style={{ '--i': Math.min(i, 8) }}><CourseCard cycle={c} students={c.students} to={'/my-courses/' + c.id}>
        {tab === 'active' && <span className={'my-today ' + (c.markedToday ? (c.markedToday >= c.students ? 'is-done' : 'is-partial') : 'is-none')}>{c.markedToday ? (c.markedToday >= c.students ? <><Check size={14} />Attendance taken today</> : `Today: ${c.markedToday} of ${c.students} marked`) : <><Hourglass size={14} />Attendance not taken today</>}</span>}
        {tab === 'completed' && <span className={'my-ended ' + (c.closedAt ? 'is-yours' : 'is-done')}>{c.closedAt ? <><Lock size={13} />Your part ended on {shortDate(c.closedAt, 'Africa/Cairo')}</> : <><Check size={13} />Course completed</>}</span>}
      </CourseCard></li>)}</ul>}</div>}
  </Shell>;
}

function NoteSheet({ student, note, onClose, onSave, title = 'Note for today' }) {
  const [text, setText] = useState(note || ''), [saving, setSaving] = useState(false);
  return <div className="my-sheet-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
    <div className="my-sheet" role="dialog" aria-modal="true" aria-label={`Note for ${student.name}`}>
      <h2>{title}</h2>
      <p dir="auto">{student.name}</p>
      <textarea autoFocus maxLength={500} rows={4} value={text} onChange={e => setText(e.target.value)} placeholder="e.g. Came 20 minutes late" />
      <div className="my-sheet-actions"><button type="button" className="my-btn-ghost" disabled={saving} onClick={onClose}>Cancel</button><button type="button" className="my-btn-primary" disabled={saving} onClick={async () => { setSaving(true); try { await onSave(text); onClose(); } catch { /* the error is shown */ } finally { setSaving(false); } }}>{saving ? 'Saving…' : 'Save note'}</button></div>
    </div>
  </div>;
}

// Present / Absent as one control: a highlight glides to the chosen side.
function MarkSwitch({ student, record, disabled, onMark }) {
  const state = record ? (record.present ? 'present' : 'absent') : 'none';
  return <div className={'my-switch is-' + state} role="group" aria-label={`Attendance for ${student.name}`}>
    <span className="my-switch-glide" aria-hidden="true" />
    <button type="button" aria-pressed={state === 'present'} disabled={disabled} title={state === 'present' ? 'Tap again to remove the mark' : undefined} onClick={() => onMark(state === 'present' ? null : true)}><Check size={17} strokeWidth={2.6} />Present</button>
    <button type="button" aria-pressed={state === 'absent'} disabled={disabled} title={state === 'absent' ? 'Tap again to remove the mark' : undefined} onClick={() => onMark(state === 'absent' ? null : false)}><X size={17} strokeWidth={2.6} />Absent</button>
  </div>;
}


// The course's one final test (always open, not tied to dates): the instructor sets the maximum score and enters
// each student's score or marks them absent, with a note if needed. Each change saves on its own. Submitting locks
// the results for the instructor; the main mod and admins can still change or unlock them.
function FinalTest({ cycleId }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [saving, setSaving] = useState({}), [saved, setSaved] = useState({});
  const [draft, setDraft] = useState({}), [maxDraft, setMaxDraft] = useState(''), [noteFor, setNoteFor] = useState(null), [confirm, setConfirm] = useState(false), [submitting, setSubmitting] = useState(false);
  const apply = d => { setData(d); setMaxDraft(d.test.maxScore ?? ''); setDraft(Object.fromEntries(d.scores.map(s => [s.studentId, s.score ?? '']))); };
  const [attempt, setAttempt] = useState(0);
  // A dropped connection is tried again a few times on its own before showing the message with Try again.
  useEffect(() => {
    let live = true;
    const load = async () => {
      for (let i = 0; ; i++) {
        try { const { data } = await axios.get(`/my/courses/${cycleId}/test`); if (live) { setError(''); apply(data); } return; }
        catch (e) {
          if (e.response || i >= 2) { if (live) setError(e.response?.data?.error || 'No connection. Check your internet and try again.'); return; }
          await new Promise(r => setTimeout(r, 1500 * (i + 1)));
          if (!live) return;
        }
      }
    };
    load();
    return () => { live = false; };
  }, [cycleId, attempt]);
  const save = async (body, key) => {
    setSaving(s => ({ ...s, [key]: true }));
    try {
      const { data: next } = await axios.put(`/my/courses/${cycleId}/test`, body);
      setData(next);
      setSaved(s => ({ ...s, [key]: Date.now() }));
      return next;
    } catch (e) {
      toast.error(e.response?.data?.error || 'The final test could not be saved.');
      throw e;
    } finally { setSaving(s => ({ ...s, [key]: false })); }
  };
  if (error) return <div className="my-error my-error-retry" role="alert"><p>{error}</p><button type="button" className="my-btn-ghost" onClick={() => { setError(''); setData(null); setAttempt(n => n + 1); }}><RefreshCw size={14} />Try again</button></div>;
  if (!data) return <div className="my-skeleton is-course" aria-label="Loading the final test"><span /><span /></div>;
  const { test, students, canEdit } = data;
  const byStudent = Object.fromEntries(data.scores.map(s => [s.studentId, s]));
  const current = students.filter(s => !s.left);
  const entered = current.filter(s => byStudent[s.id] && (byStudent[s.id].absent || byStudent[s.id].score !== null)).length;
  const scored = data.scores.filter(s => s.score !== null).map(s => s.score);
  const average = scored.length ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10 : null;
  const saveMax = () => { if (String(maxDraft) !== String(test.maxScore ?? '')) save({ maxScore: maxDraft === '' ? null : maxDraft }, 'max').catch(() => setMaxDraft(test.maxScore ?? '')); };
  const saveScore = student => {
    const value = draft[student.id] ?? '';
    const existing = byStudent[student.id];
    if (String(value) === String(existing?.score ?? '')) return;
    save({ scores: [{ studentId: student.id, score: value === '' ? null : value, absent: false }] }, student.id).catch(() => setDraft(d => ({ ...d, [student.id]: existing?.score ?? '' })));
  };
  const toggleAbsent = student => {
    const absent = !byStudent[student.id]?.absent;
    save({ scores: [{ studentId: student.id, score: absent ? null : draft[student.id] || null, absent }] }, student.id).then(() => { if (absent) setDraft(d => ({ ...d, [student.id]: '' })); }).catch(() => {});
  };
  const submit = async () => {
    setSubmitting(true);
    try { const { data: next } = await axios.post(`/my/courses/${cycleId}/test/submit`); apply(next); setConfirm(false); toast.success('Results submitted'); }
    catch (e) { toast.error(e.response?.data?.error || 'The results could not be submitted.'); }
    finally { setSubmitting(false); }
  };
  return <div className="my-test">
    <section className="my-test-head">
      <div className="my-test-title"><ClipboardList size={18} /><div><strong>Final test</strong><small>{test.submittedAt ? `Submitted ${shortDate(test.submittedAt, 'Africa/Cairo')} · locked` : canEdit ? 'Each score saves on its own. Submit when everyone has a result.' : 'Read only'}</small></div></div>
      <label className="my-test-max"><span>Out of</span><input type="number" inputMode="decimal" min="1" max="1000" step="any" disabled={!canEdit} value={maxDraft} placeholder="e.g. 100" onChange={e => setMaxDraft(e.target.value)} onBlur={saveMax} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} />{saving.max ? <RefreshCw size={14} className="my-test-spin" /> : null}</label>
      {(entered > 0 || average !== null) && <div className="my-test-stats"><span><b>{entered}</b> of {current.length} entered</span>{average !== null && <span>Average <b>{average}</b>{test.maxScore ? ` / ${test.maxScore}` : ''}</span>}</div>}
    </section>
    {test.submittedAt && <p className="my-finished"><Lock size={15} />These results are submitted and locked. Ask the main mod if something needs to change.</p>}
    {!current.length ? <p className="my-muted">No students in this course yet.</p> : <ul className="my-test-list">{students.map((s, i) => {
      const r = byStudent[s.id];
      const state = r?.absent ? 'absent' : r && r.score !== null ? 'done' : 'none';
      return <li key={s.id} className={'is-' + state} style={{ '--i': Math.min(i, 10) }}>
        <span className="my-avatar" aria-hidden="true">{state === 'absent' ? <UserX size={17} /> : state === 'done' ? <Check size={18} strokeWidth={3} /> : initialsOf(s.name)}</span>
        <div className="my-test-who"><strong dir="auto">{s.name}</strong>{s.left && <small>Left the course</small>}{r?.note && <p className="my-note" dir="auto"><StickyNote size={12} />{r.note}</p>}</div>
        <div className="my-test-entry">
          {r?.absent ? <span className="my-test-absent">Absent</span> : <label className="my-test-score"><input type="number" inputMode="decimal" min="0" step="any" aria-label={`Score for ${s.name}`} disabled={!canEdit || !test.maxScore || s.left} placeholder={test.maxScore ? '—' : 'Set max'} value={draft[s.id] ?? ''} onChange={e => setDraft(d => ({ ...d, [s.id]: e.target.value }))} onBlur={() => saveScore(s)} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} /><span>/ {test.maxScore ?? '—'}</span></label>}
          {canEdit && !s.left && <div className="my-test-actions">
            <button type="button" className={'my-chip-btn' + (r?.absent ? ' on' : '')} aria-pressed={Boolean(r?.absent)} disabled={saving[s.id]} onClick={() => toggleAbsent(s)}><UserX size={14} />Absent</button>
            <button type="button" className={'my-chip-btn' + (r?.note ? ' has-note' : '')} disabled={saving[s.id]} onClick={() => setNoteFor(s)}><StickyNote size={14} />Note</button>
          </div>}
          <small className="my-test-saved" aria-live="polite">{saving[s.id] ? 'Saving…' : saved[s.id] ? 'Saved' : ''}</small>
        </div>
      </li>;
    })}</ul>}
    {canEdit && current.length > 0 && <div className="my-summary my-test-bar"><span>{entered} of {current.length} entered</span><button type="button" className="my-btn-primary" disabled={!test.maxScore || entered < current.length} onClick={() => setConfirm(true)}><Send size={15} />Submit results</button></div>}
    {noteFor && <NoteSheet title="Note on the final test" student={noteFor} note={byStudent[noteFor.id]?.note} onClose={() => setNoteFor(null)} onSave={text => save({ scores: [{ studentId: noteFor.id, score: byStudent[noteFor.id]?.score ?? (draft[noteFor.id] === '' ? null : draft[noteFor.id] ?? null), absent: Boolean(byStudent[noteFor.id]?.absent), note: text }] }, noteFor.id)} />}
    {confirm && <div className="my-sheet-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget && !submitting) setConfirm(false); }}>
      <div className="my-sheet" role="dialog" aria-modal="true" aria-label="Submit the results">
        <h2>Submit the results?</h2>
        <p>After you submit, you cannot change the scores anymore. Only the main mod can change or unlock them.</p>
        <div className="my-sheet-actions"><button type="button" className="my-btn-ghost" disabled={submitting} onClick={() => setConfirm(false)}>Not yet</button><button type="button" className="my-btn-primary" disabled={submitting} onClick={submit}>{submitting ? 'Submitting…' : 'Submit'}</button></div>
      </div>
    </div>}
  </div>;
}

function CourseView() {
  const { cycleId } = useParams();
  const [data, setData] = useState(null), [error, setError] = useState('');
  const [records, setRecords] = useState([]), [noteFor, setNoteFor] = useState(null), [openDay, setOpenDay] = useState(null);
  const [skew, setSkew] = useState(0), [clock, setClock] = useState(Date.now);
  // Attendance or the final test.
  const [view, setView] = useState('attendance');
  const latest = useRef([]);
  latest.current = records;
  const load = useCallback(() => axios.get('/my/courses/' + cycleId).then(({ data }) => { const receivedAt = Date.now(); setData(data); setRecords(data.records); setClock(receivedAt); setSkew(new Date(data.now).getTime() - receivedAt); }).catch(e => setError(e.response?.data?.error || 'This course could not be loaded.')), [cycleId]);
  useEffect(() => { load(); }, [load]);
  // The edit windows (2 hours) count down on screen.
  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 15000); return () => clearInterval(t); }, []);
  const now = clock + skew;
  const today = data?.today;
  const todays = useMemo(() => Object.fromEntries(records.filter(r => r.day === today).map(r => [r.studentId, r])), [records, today]);
  const taking = Boolean(data && !data.cycle.isFinished && !data.cycle.closedAt);
  const historyDays = useMemo(() => [...new Set(records.filter(r => !taking || r.day !== today).map(r => r.day))].sort().reverse(), [records, taking, today]);
  // Marks show at once. Without a connection they wait ("Not saved yet") and are sent again every few seconds and
  // as soon as the phone is back online; if the server refuses one, it goes back and the reason is shown.
  const [waiting, setWaiting] = useState({});
  const waitingRef = useRef({});
  waitingRef.current = waiting;
  const applySaved = (studentId, saved) => setRecords(list => [...list.filter(r => !(r.studentId === studentId && r.day === today)), ...(saved.cleared ? [] : [saved])]);
  const send = (studentId, change) => axios.put(`/my/courses/${cycleId}/attendance`, { studentId, ...change }).then(r => r.data);
  const mark = async (student, change) => {
    if (!taking) return;
    const before = latest.current;
    const current = before.find(r => r.studentId === student.id && r.day === today);
    if (change.present === null) setRecords(list => list.filter(r => !(r.studentId === student.id && r.day === today)));
    else {
      const optimistic = current
        ? { ...current, ...change }
        : { id: 'pending-' + student.id, studentId: student.id, day: today, present: change.present, note: change.note ?? null, mine: true, createdAt: new Date(now).toISOString(), editableUntil: new Date(now + (data?.editWindowMinutes || 120) * 60000).toISOString() };
      setRecords(list => [...list.filter(r => !(r.studentId === student.id && r.day === today)), optimistic]);
    }
    const queued = waitingRef.current[student.id];
    const combined = queued ? { ...queued, ...change } : change;
    try {
      applySaved(student.id, await send(student.id, combined));
      if (queued) setWaiting(w => { const { [student.id]: _, ...rest } = w; return rest; });
    } catch (e) {
      if (!e.response) { setWaiting(w => ({ ...w, [student.id]: combined })); return; }
      setRecords(before);
      toast.error(e.response?.data?.error || 'The attendance could not be saved.');
      if ([403, 409].includes(e.response?.status)) load();
      throw e;
    }
  };
  useEffect(() => {
    if (!taking || !Object.keys(waiting).length) return;
    let busy = false;
    const retry = async () => {
      if (busy) return;
      busy = true;
      for (const [studentId, change] of Object.entries(waitingRef.current)) {
        try {
          applySaved(studentId, await send(studentId, change));
          setWaiting(w => { const { [studentId]: _, ...rest } = w; return rest; });
        } catch (e) {
          if (!e.response) break;
          setWaiting(w => { const { [studentId]: _, ...rest } = w; return rest; });
          toast.error(e.response?.data?.error || 'A mark could not be saved.');
          load();
        }
      }
      busy = false;
    };
    const timer = setInterval(retry, 5000);
    window.addEventListener('online', retry);
    return () => { clearInterval(timer); window.removeEventListener('online', retry); };
  }, [taking, Object.keys(waiting).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <Shell back><p className="my-error" role="alert">{error}</p></Shell>;
  if (!data) return <Shell back><div className="my-skeleton is-course" aria-label="Loading the course"><span /><span /><span /></div></Shell>;
  const { cycle, students } = data;
  const counts = students.reduce((n, s) => { const r = todays[s.id]; n[r ? (r.present ? 'present' : 'absent') : 'none']++; return n; }, { present: 0, absent: 0, none: 0 });
  const nameOf = id => students.find(s => s.id === id)?.name || 'Former student';
  return <Shell back>
    <div className="my-course-head"><CourseCard cycle={cycle} students={students.length} heading="h1" /></div>
    <div className="my-tabs" role="tablist" aria-label="Course" data-active={view === 'test' ? 'completed' : 'active'}>
      <span className="my-tabs-glide" aria-hidden="true" />
      <button type="button" role="tab" aria-selected={view === 'attendance'} className={view === 'attendance' ? 'active' : ''} onClick={() => setView('attendance')}>Attendance</button>
      <button type="button" role="tab" aria-selected={view === 'test'} className={view === 'test' ? 'active' : ''} onClick={() => setView('test')}>Final test</button>
    </div>
    {view === 'test' ? <div key="test" className="my-tab-panel"><FinalTest cycleId={cycle.id} /></div> : <div key="attendance" className="my-tab-panel">
    {taking ? <>
      <div className="my-today-banner"><CalendarDays size={18} /><div><strong>Today · {dayLabel(today)}</strong><small>You are taking today’s attendance. For {hoursText(data.editWindowMinutes)} after marking a student you can change the mark or its note, or tap it again to remove it.</small></div></div>
      {!students.length ? <p className="my-muted">No students in this course yet.</p> : <ul className="my-students">{students.map((s, i) => {
        const r = todays[s.id];
        const left = r ? new Date(r.editableUntil).getTime() - now : 0;
        const theirs = r && r.mine === false;
        const open = !theirs && (!r || left > 0);
        const state = r ? (r.present ? 'present' : 'absent') : 'none';
        const unsaved = Boolean(waiting[s.id]);
        return <li key={s.id} className={'is-' + state} style={{ '--i': Math.min(i, 10) }}>
          <div className="my-student-main">
          <span className="my-avatar" aria-hidden="true">{state === 'present' ? <Check size={18} strokeWidth={3} /> : state === 'absent' ? <X size={18} strokeWidth={3} /> : initialsOf(s.name)}</span>
          <div className="my-student">
            <div className="my-student-top"><strong dir="auto">{s.name}</strong><span className="my-state">{state === 'present' ? <><Check size={13} strokeWidth={3} />Present</> : state === 'absent' ? <><X size={13} strokeWidth={3} />Absent</> : 'Not marked yet'}</span></div>
            {s.englishName && <small>{s.englishName}</small>}
            {s.mobile && <small className="my-phone"><Phone size={12} />{s.mobile}</small>}
            {r?.note && <p className="my-note" dir="auto"><StickyNote size={12} />{r.note}</p>}
            {unsaved ? <small className="my-window is-waiting"><RefreshCw size={12} />Not saved yet · retrying</small> : r && <small className={'my-window' + (open ? '' : ' is-locked')}>{theirs ? <><Lock size={12} />Already marked</> : open ? <><Clock3 size={12} />Can change for {hoursText(Math.min(data.editWindowMinutes, Math.max(1, Math.ceil(left / 60000))))} · tap again to remove</> : <><Lock size={12} />Locked</>}</small>}
          </div>
          </div>
          <div className="my-marks">
            <MarkSwitch student={s} record={r} disabled={!open} onMark={present => mark(s, { present }).catch(() => {})} />
            <button type="button" aria-label={`Note for ${s.name}`} className={'my-note-btn' + (r?.note ? ' has-note' : '')} disabled={!r || !open} title={!r ? 'Mark the student first' : undefined} onClick={() => setNoteFor(s)}><StickyNote size={18} /></button>
          </div>
        </li>;
      })}</ul>}
      {students.length > 0 && <div className="my-summary" aria-live="polite"><span className="is-present"><Check size={14} />{counts.present} present</span><span className="is-absent"><X size={14} />{counts.absent} absent</span><span>{counts.none} not marked</span></div>}
    </> : <p className="my-finished">{cycle.closedAt ? <><Lock size={15} />Your part of this course ended on {shortDate(cycle.closedAt, 'Africa/Cairo')}. Attendance from your teaching period is read-only.</> : <><Check size={15} />This course has finished. Its attendance is shown below and can no longer be changed.</>}</p>}
    <section className="my-history">
      <h2>{taking ? 'Previous days' : 'Attendance'}</h2>
      {!historyDays.length ? <p className="my-muted">{taking ? 'No attendance taken on other days.' : 'No attendance recorded.'}</p> : historyDays.map(day => {
        const dayRecords = records.filter(r => r.day === day);
        const present = dayRecords.filter(r => r.present).length;
        const isOpen = openDay === day;
        return <div key={day} className={'my-day' + (isOpen ? ' is-open' : '')}>
          <button type="button" aria-expanded={isOpen} onClick={() => setOpenDay(isOpen ? null : day)}><span>{dayShort(day)}</span><span className="my-day-count"><b className="is-present">{present} present</b> · <b className="is-absent">{dayRecords.length - present} absent</b></span><ChevronDown size={18} /></button>
          <div className="my-day-body"><div><ul>{[...dayRecords].sort((a, b) => nameOf(a.studentId).localeCompare(nameOf(b.studentId))).map(r => <li key={r.id}><span className={'my-dot-mark ' + (r.present ? 'is-present' : 'is-absent')}>{r.present ? <Check size={13} strokeWidth={3} /> : <X size={13} strokeWidth={3} />}</span><span dir="auto">{nameOf(r.studentId)}{r.note && <small dir="auto">{r.note}</small>}</span></li>)}</ul></div></div>
        </div>;
      })}
    </section>
    </div>}
    {taking && noteFor && <NoteSheet student={noteFor} note={todays[noteFor.id]?.note} onClose={() => setNoteFor(null)} onSave={text => mark(noteFor, { note: text })} />}
  </Shell>;
}

export default function MyCourses() {
  const { cycleId } = useParams();
  return cycleId ? <CourseView key={cycleId} /> : <CourseList />;
}
