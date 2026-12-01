import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { ClipboardList, Lock, LockOpen, UserX } from 'lucide-react';
import '../../styles/_attendance.scss';

// A cycle's final test in the cycle details: everyone who can see the cycle sees the maximum score and each
// student's result; admins and the main mod can change them at any time and unlock submitted results for the
// instructor. Every change is recorded in the activity log.
const when = value => (value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Cairo' }) : '');

export default function FinalTestPanel({ cycleId }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({}), [notes, setNotes] = useState({}), [maxDraft, setMaxDraft] = useState('');
  const apply = d => {
    setData(d); setMaxDraft(d.test.maxScore ?? '');
    setDraft(Object.fromEntries(d.scores.map(s => [s.studentId, s.score ?? ''])));
    setNotes(Object.fromEntries(d.scores.map(s => [s.studentId, s.note ?? ''])));
  };
  // A dropped connection is tried again a few times on its own before showing the message with Try again.
  const load = useCallback(async () => {
    for (let i = 0; ; i++) {
      try { const { data } = await axios.get(`/cycles/${cycleId}/test`); apply(data); setError(''); return; }
      catch (e) {
        if (e.response || i >= 2) { setError(e.response?.data?.error || 'No connection. Check your internet and try again.'); return; }
        await new Promise(r => setTimeout(r, 1500 * (i + 1)));
      }
    }
  }, [cycleId]);
  useEffect(() => { load(); }, [load]);
  const save = async body => {
    setBusy(true);
    try { const { data: next } = await axios.put(`/cycles/${cycleId}/test`, body); apply(next); }
    catch (e) { toast.error(e.response?.data?.error || 'The final test could not be saved.'); load(); }
    finally { setBusy(false); }
  };
  if (error) return <div className="alert-error final-test-retry" role="alert"><span>{error}</span><button type="button" className="btn-secondary" onClick={() => { setError(''); setData(null); load(); }}>Try again</button></div>;
  if (!data) return <p className="muted">Loading the final test…</p>;
  const { test, students, scores, canEdit } = data;
  const byStudent = Object.fromEntries(scores.map(s => [s.studentId, s]));
  const values = scores.filter(s => s.score !== null).map(s => s.score);
  const stat = values.length ? { avg: Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10, hi: Math.max(...values), lo: Math.min(...values) } : null;
  const current = students.filter(s => !s.left);
  const entered = current.filter(s => byStudent[s.id] && (byStudent[s.id].absent || byStudent[s.id].score !== null)).length;
  const row = (studentId, patch) => {
    const r = byStudent[studentId] || {};
    return { studentId, score: r.absent ? null : r.score ?? null, absent: Boolean(r.absent), note: r.note ?? null, ...patch };
  };
  return <div className="final-test detail-fade">
    <div className="final-test-head">
      <div className="final-test-status">
        <ClipboardList size={18} />
        <div><strong>{test.submittedAt ? 'Submitted by the instructor' : 'Not submitted yet'}</strong><small>{test.submittedAt ? `${when(test.submittedAt)}${test.submittedBy ? ' · ' + test.submittedBy : ''} · locked for the instructor` : 'The instructor can still change the scores.'}</small></div>
        {test.submittedAt && canEdit && <button type="button" className="btn-secondary" disabled={busy} onClick={async () => { setBusy(true); try { const { data: next } = await axios.post(`/cycles/${cycleId}/test/reopen`); apply(next); toast.success('Unlocked for the instructor'); } catch (e) { toast.error(e.response?.data?.error || 'Could not unlock.'); } finally { setBusy(false); } }}><LockOpen size={15} />Unlock for the instructor</button>}
        {test.submittedAt && !canEdit && <Lock size={15} className="muted" />}
      </div>
      <div className="final-test-facts">
        <label>Out of{canEdit ? <input className="input-field" type="number" min="1" max="1000" step="any" value={maxDraft} placeholder="Not set" onChange={e => setMaxDraft(e.target.value)} onBlur={() => { if (String(maxDraft) !== String(test.maxScore ?? '')) save({ maxScore: maxDraft === '' ? null : maxDraft }); }} /> : <b>{test.maxScore ?? 'Not set'}</b>}</label>
        <span>Entered <b>{entered}</b> / {current.length}</span>
        {stat && <><span>Average <b>{stat.avg}</b></span><span>Highest <b>{stat.hi}</b></span><span>Lowest <b>{stat.lo}</b></span></>}
      </div>
    </div>
    {!students.length ? <p className="muted">No students in this cycle.</p> : <div className="table-scroll"><table className="data-table final-test-table">
      <thead><tr><th>Student</th><th>Score</th><th>Absent</th><th>Note</th></tr></thead>
      <tbody>{students.map(s => {
        const r = byStudent[s.id];
        return <tr key={s.id} className={r?.absent ? 'is-absent' : ''}>
          <td><strong dir="auto">{s.name}</strong>{s.left && <small>Left the cycle</small>}</td>
          <td>{canEdit && !r?.absent ? <span className="final-test-score"><input className="input-field" type="number" min="0" step="any" aria-label={`Score for ${s.name}`} disabled={busy || !test.maxScore} value={draft[s.id] ?? ''} placeholder={test.maxScore ? '—' : 'Set max'} onChange={e => setDraft(d => ({ ...d, [s.id]: e.target.value }))} onBlur={() => { if (String(draft[s.id] ?? '') !== String(r?.score ?? '')) save({ scores: [row(s.id, { score: draft[s.id] === '' ? null : draft[s.id], absent: false })] }); }} /><small>/ {test.maxScore ?? '—'}</small></span> : r?.absent ? <span className="final-test-absent"><UserX size={13} />Absent</span> : r?.score != null ? <b>{r.score}<small> / {test.maxScore}</small></b> : <span className="muted">—</span>}</td>
          <td>{canEdit ? <input type="checkbox" aria-label={`${s.name} was absent`} disabled={busy} checked={Boolean(r?.absent)} onChange={e => save({ scores: [row(s.id, { absent: e.target.checked, score: e.target.checked ? null : draft[s.id] === '' ? null : draft[s.id] ?? null })] })} /> : r?.absent ? 'Yes' : ''}</td>
          <td>{canEdit ? <input className="input-field final-test-note" maxLength={500} aria-label={`Note for ${s.name}`} disabled={busy} value={notes[s.id] ?? ''} placeholder="Optional" onChange={e => setNotes(n => ({ ...n, [s.id]: e.target.value }))} onBlur={() => { if ((notes[s.id] ?? '') !== (r?.note ?? '')) save({ scores: [row(s.id, { note: notes[s.id] })] }); }} /> : <span dir="auto" className="final-test-note-text">{r?.note || ''}</span>}</td>
        </tr>;
      })}</tbody>
    </table></div>}
  </div>;
}
