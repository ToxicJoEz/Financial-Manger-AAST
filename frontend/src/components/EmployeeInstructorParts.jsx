import { useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { KeyRound, UserPlus, Trash2 } from 'lucide-react';
import { AttendanceGrid } from './courses/AttendanceGrid';
import '../styles/_attendance.scss';

const when = value => (value ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Never');
const shortDate = value => (value ? new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—');

// The employee's instructor account (admins and the main mod): create it with a username and password, reset the
// password, or remove it. With it, the employee signs in and sees only My courses.
export function InstructorAccount({ employeeId, onChanged }) {
  const [account, setAccount] = useState(undefined), [username, setUsername] = useState(''), [password, setPassword] = useState('');
  const [resetting, setResetting] = useState(false), [busy, setBusy] = useState(false);
  useEffect(() => { axios.get(`/employees/${employeeId}/account`).then(({ data }) => setAccount(data.account)).catch(() => setAccount(null)); }, [employeeId]);
  const run = async (work, success) => {
    setBusy(true);
    try { await work(); toast.success(success); onChanged?.(); } catch (e) { toast.error(e.response?.data?.error || 'That did not work. Try again.'); } finally { setBusy(false); }
  };
  if (account === undefined) return <p className="muted">Loading account…</p>;
  return <div className="instructor-account">
    {!account ? <>
      <p className="muted">No account yet. Create one so this employee can sign in and take attendance on their courses (they see nothing else).</p>
      <form onSubmit={e => { e.preventDefault(); run(async () => { const { data } = await axios.post(`/employees/${employeeId}/account`, { username, password }); setAccount(data.account); setUsername(''); setPassword(''); }, 'Instructor account created'); }}>
        <label>Username<input className="input-field" autoComplete="off" value={username} onChange={e => setUsername(e.target.value)} required minLength={3} maxLength={40} /></label>
        <label>Password<input className="input-field" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} /></label>
        <button className="btn-primary" disabled={busy}><UserPlus size={15} />{busy ? 'Creating…' : 'Create account'}</button>
      </form>
    </> : <>
      <div className="account-line"><span>Username <b>{account.username}</b></span><span>Last sign-in <b>{when(account.lastLogin)}</b></span><span>Created <b>{shortDate(account.createdAt)}</b></span></div>
      {resetting ? <form onSubmit={e => { e.preventDefault(); run(async () => { await axios.put(`/employees/${employeeId}/account/password`, { password }); setPassword(''); setResetting(false); }, 'Password changed'); }}>
        <label>New password<input className="input-field" type="password" autoComplete="new-password" autoFocus value={password} onChange={e => setPassword(e.target.value)} required minLength={8} /></label>
        <span />
        <div className="account-actions"><button type="button" className="btn-secondary" disabled={busy} onClick={() => { setResetting(false); setPassword(''); }}>Cancel</button><button className="btn-primary" disabled={busy}>Save password</button></div>
      </form> : <div className="account-actions">
        <button type="button" className="btn-secondary" onClick={() => setResetting(true)}><KeyRound size={15} />Reset password</button>
        <button type="button" className="btn-secondary management-danger" disabled={busy} onClick={() => { if (window.confirm(`Remove ${account.username}'s account? They will no longer be able to sign in. Their attendance stays.`)) run(async () => { await axios.delete(`/employees/${employeeId}/account`); setAccount(null); }, 'Account removed'); }}><Trash2 size={15} />Remove account</button>
      </div>}
    </>}
  </div>;
}

// Attendance sheets for every cycle the employee teaches or taught (read-only here; correct it from the cycle).
export function EmployeeAttendance({ employeeId }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [show, setShow] = useState('active');
  useEffect(() => { axios.get(`/employees/${employeeId}/attendance`).then(({ data }) => setData(data)).catch(e => setError(e.response?.data?.error || 'The attendance sheets could not be loaded.')); }, [employeeId]);
  if (error) return <p className="alert-error" role="alert">{error}</p>;
  if (!data) return <div className="loading-state" role="status"><span className="loading-spinner" />Loading attendance…</div>;
  const sheets = data.sheets.filter(s => (show === 'active' ? !s.cycle.isFinished : s.cycle.isFinished));
  return <div className="employee-attendance detail-fade">
    <div className="student-cycle-filters">{[['active', 'Active cycles'], ['completed', 'Completed cycles']].map(([value, label]) => <button key={value} aria-pressed={show === value} className={show === value ? 'active' : ''} onClick={() => setShow(value)}>{label}<span>{data.sheets.filter(s => (value === 'active' ? !s.cycle.isFinished : s.cycle.isFinished)).length}</span></button>)}</div>
    {!sheets.length ? <p className="muted">No {show} cycles.</p> : sheets.map(sheet => {
      const present = sheet.records.filter(r => r.present).length;
      return <section key={sheet.cycle.id} className="employee-attendance-sheet">
        <header><h4>{sheet.cycle.name}</h4><span>{sheet.cycle.branch} · {shortDate(sheet.cycle.startDate)} – {shortDate(sheet.cycle.endDate)} · {sheet.days.length} day{sheet.days.length === 1 ? '' : 's'} taken{sheet.records.length ? ` · ${Math.round((present / sheet.records.length) * 100)}% attended` : ''}</span></header>
        <AttendanceGrid students={sheet.students} days={sheet.days} records={sheet.records} today={data.today} />
      </section>;
    })}
  </div>;
}
