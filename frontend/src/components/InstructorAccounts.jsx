import { useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { AnimatePresence } from 'framer-motion';
import { GraduationCap, KeyRound, Trash2, LockOpen } from 'lucide-react';
import Dialog from './Dialog';
import { getBranchColor } from '../utils/branchColors';
import '../styles/_attendance.scss';

// Instructor accounts in Team & access, apart from the team (admins and the main mod): each linked to an employee
// and only able to take attendance. Unlock, reset the password, ban or unban, or remove the account here.
const lastActive = value => (value ? new Date(value).toLocaleDateString('en-GB', { year: '2-digit', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'Never');

export default function InstructorAccounts({ refreshKey }) {
  const [accounts, setAccounts] = useState(null), [error, setError] = useState('');
  const [resetting, setResetting] = useState(null), [removing, setRemoving] = useState(null), [busy, setBusy] = useState(false), [password, setPassword] = useState('');
  const load = () => axios.get('/users/instructors').then(({ data }) => { setAccounts(data); setError(''); }).catch(e => setError(e.response?.data?.error || 'Instructor accounts could not be loaded.'));
  useEffect(() => { load(); }, [refreshKey]);
  const run = async (work, done) => {
    setBusy(true);
    try { await work(); toast.success(done); load(); return true; } catch (e) { toast.error(e.response?.data?.error || 'That did not work. Try again.'); return false; } finally { setBusy(false); }
  };
  return <section className="instructor-accounts">
    <div className="instructor-accounts-head"><div><h2><GraduationCap size={18} />Instructor accounts</h2><p>They sign in to take attendance on their own courses and see nothing else. Create one from the employee’s details in Employees.</p></div><span>{accounts ? accounts.length : '…'}</span></div>
    <div className="card overflow-x-auto">
      {error ? <p className="alert-error" role="alert">{error}</p> : !accounts ? <p className="text-muted">Loading instructor accounts…</p> : !accounts.length ? <p className="text-muted instructor-accounts-empty">No instructor accounts yet.</p> :
        <table className="mu-table team-table instructor-table w-full">
          <thead><tr><th>Instructor</th><th>Employee</th><th>Status</th><th>Last active</th><th aria-label="Actions" /></tr></thead>
          <tbody>{accounts.map(a => <tr key={a.id}>
            <td><div className="team-person"><span className="team-avatar is-instructor">{(a.instructor?.name || a.username).charAt(0).toUpperCase()}</span><div><strong dir="auto">{a.instructor?.name || [a.firstName, a.lastName].filter(Boolean).join(' ') || a.username}</strong><small>Signs in as {a.username}</small></div></div></td>
            <td>{a.instructor ? <><small className="team-access">{a.instructor.employeeId ? 'ID ' + a.instructor.employeeId : 'No employee ID'}</small><div className="instructor-branches">{String(a.instructor.branches || '').split(',').filter(Boolean).map(b => <span key={b} style={{ '--branch-color': getBranchColor(b) }}>{b}</span>)}</div>{a.instructor.archivedAt && <span className="badge badge-warning">Employee archived · access closed</span>}</> : <span className="badge badge-warning">No employee linked</span>}</td>
            <td><div className="team-status">{a.isBanned ? <span className="badge badge-error">Banned</span> : a.isActive ? <span className="badge badge-success">Active</span> : <span className="badge badge-error">Deactivated</span>}{a.isLocked && <span className="badge badge-warning">Locked (too many sign-in attempts)</span>}</div></td>
            <td className="team-last">{lastActive(a.lastLogin)}</td>
            <td><div className="team-actions">
              {a.isLocked && <button className="btn-sm btn-outline" disabled={busy} onClick={() => run(() => axios.post(`/users/${a.id}/unlock`), `${a.username} unlocked`)}><LockOpen size={13} />Unlock</button>}
              {a.instructor && <button className="btn-sm btn-outline" disabled={busy} onClick={() => { setPassword(''); setResetting(a); }}><KeyRound size={13} />Reset password</button>}
              <button className={`btn-sm ${a.isBanned ? 'btn-outline' : 'btn-danger'}`} disabled={busy} onClick={() => run(() => axios.put(`/users/${a.id}/status`, { isBanned: !a.isBanned }), `${a.username} ${a.isBanned ? 'unbanned' : 'banned'}`)}>{a.isBanned ? 'Unban' : 'Ban'}</button>
              {a.instructor && <button className="btn-sm btn-outline team-delete" disabled={busy} onClick={() => setRemoving(a)}><Trash2 size={13} />Remove</button>}
            </div></td>
          </tr>)}</tbody>
        </table>}
    </div>
    <AnimatePresence>{resetting && <Dialog title="Reset password" onClose={busy ? () => {} : () => setResetting(null)}>
      <form className="modal-content card team-dialog" onSubmit={async e => { e.preventDefault(); if (await run(() => axios.put(`/employees/${resetting.instructor.id}/account/password`, { password }), 'Password changed. Share it privately.')) setResetting(null); }}>
        <h3><KeyRound size={18} />New password for {resetting.username}</h3>
        <p>They can change it themselves afterwards from their My courses page.</p>
        <input className="input-field" type="password" autoComplete="new-password" autoFocus minLength={8} required placeholder="At least 8 characters" value={password} onChange={e => setPassword(e.target.value)} />
        <div className="payment-entry-actions"><button type="button" className="btn-secondary" disabled={busy} onClick={() => setResetting(null)}>Cancel</button><button className="btn-primary" disabled={busy}>Save password</button></div>
      </form>
    </Dialog>}</AnimatePresence>
    <AnimatePresence>{removing && <Dialog title="Remove instructor account" onClose={busy ? () => {} : () => setRemoving(null)}>
      <div className="modal-content card max-w-sm w-full relative">
        <h3 className="team-confirm-title">Remove {removing.username}?</h3>
        <p className="text-muted">They will no longer be able to sign in. The employee and all the attendance they took stay. You can give them a new account later from Employees.</p>
        <div className="flex justify-end gap-3"><button className="btn-secondary" disabled={busy} onClick={() => setRemoving(null)}>Cancel</button><button className="btn-primary btn-danger-solid" disabled={busy} onClick={async () => { if (await run(() => axios.delete(`/employees/${removing.instructor.id}/account`), 'Account removed')) setRemoving(null); }}>Remove account</button></div>
      </div>
    </Dialog>}</AnimatePresence>
  </section>;
}
