import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { Check, X, StickyNote, CalendarPlus, AlertTriangle, Download, FileSpreadsheet } from 'lucide-react';
import { ABSENCE_WARNING } from '../../utils/attendanceExport';
import Dialog from '../Dialog';
import DateInput from '../DateInput';
import '../../styles/_attendance.scss';

// Attendance as a grid: one row per student, one column per day, ✓ attended / ✗ absent, a note mark, and each
// student's total. Students with 3 or more absences are flagged. Editable (admins and the main mod): click a cell to
// set, change or clear it, on any past day. Everyone else who can see the cycle sees it read-only.
const dayHead = day => new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayLong = day => new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export function AttendanceGrid({ students, days, records, today, onCell, extraDays = [] }) {
  const allDays = [...new Set([...days, ...extraDays])].sort();
  const byKey = new Map(records.map(r => [r.studentId + '|' + r.day, r]));
  if (!students.length) return <p className="muted attendance-empty">No students in this cycle.</p>;
  if (!allDays.length) return <p className="muted attendance-empty">No attendance taken yet.</p>;
  return <div className="attendance-scroll">
    <table className="attendance-grid">
      <thead><tr><th className="att-name">Student</th>{allDays.map(d => <th key={d} className={d === today ? 'is-today' : ''} title={dayLong(d)}>{dayHead(d)}</th>)}<th className="att-total">Attended</th></tr></thead>
      <tbody>{students.map(s => {
        const mine = allDays.map(d => byKey.get(s.id + '|' + d)).filter(Boolean);
        const present = mine.filter(r => r.present).length, absent = mine.length - present;
        return <tr key={s.id} className={(s.left ? 'is-left' : '') + (absent >= ABSENCE_WARNING ? ' is-warned' : '')}>
          <th className="att-name"><span dir="auto">{s.name}</span>{s.left && <small>left the cycle</small>}{absent >= ABSENCE_WARNING && <em className="att-warn"><AlertTriangle size={11} />{absent} absences</em>}</th>
          {allDays.map(d => {
            const r = byKey.get(s.id + '|' + d);
            const label = `${s.name}, ${dayLong(d)}: ${r ? (r.present ? 'attended' : 'absent') : 'not marked'}${r?.note ? ' · ' + r.note : ''}`;
            const content = <>{r ? (r.present ? <Check size={15} strokeWidth={3} /> : <X size={15} strokeWidth={3} />) : <span className="att-blank">·</span>}{r?.note && <StickyNote size={10} className="att-has-note" />}</>;
            return <td key={d} className={r ? (r.present ? 'is-present' : 'is-absent') : 'is-none'} title={label}>
              {onCell && !s.left ? <button type="button" aria-label={label} onClick={() => onCell(s, d, r)}>{content}</button> : <span className="att-cell">{content}</span>}
            </td>;
          })}
          <td className="att-total">{mine.length ? <><b>{present}</b>/{mine.length}<small>{Math.round((present / mine.length) * 100)}%</small></> : '—'}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

// One cell: attended, absent or not marked, with a note.
function CellDialog({ cell, onClose, onSave }) {
  const [present, setPresent] = useState(cell.record ? cell.record.present : true);
  const [note, setNote] = useState(cell.record?.note || ''), [saving, setSaving] = useState(false);
  const save = async value => { setSaving(true); try { await onSave(value); onClose(); } catch { /* shown by onSave */ } finally { setSaving(false); } };
  return <Dialog title="Attendance" onClose={saving ? () => {} : onClose}>
    <div className="modal-content card attendance-cell-dialog">
      <h3 dir="auto">{cell.student.name}</h3>
      <p className="muted">{dayLong(cell.day)}{cell.record ? ` · marked by ${cell.record.instructorName || cell.record.markedBy}` : ''}</p>
      <div className="attendance-choice" role="group" aria-label="Attendance">
        <button type="button" className={'is-yes' + (present ? ' on' : '')} aria-pressed={present} onClick={() => setPresent(true)}><Check size={18} strokeWidth={3} />Attended</button>
        <button type="button" className={'is-no' + (!present ? ' on' : '')} aria-pressed={!present} onClick={() => setPresent(false)}><X size={18} strokeWidth={3} />Absent</button>
      </div>
      <label className="input-label" htmlFor="attendance-note">Note (optional)</label>
      <textarea id="attendance-note" className="input-field" rows={3} maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
      <div className="payment-entry-actions">
        {cell.record && <button type="button" className="btn-secondary management-danger" disabled={saving} onClick={() => save({ present: null })}>Clear mark</button>}
        <button type="button" className="btn-secondary" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" disabled={saving} onClick={() => save({ present, note })}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  </Dialog>;
}

// A cycle's attendance: the grid for everyone who can see the cycle; admins and the main mod can also correct any
// day and take attendance for a day. PDF and Excel exports for everyone.
export default function CycleAttendance({ cycleId }) {
  const [data, setData] = useState(null), [error, setError] = useState('');
  const [cell, setCell] = useState(null), [extraDays, setExtraDays] = useState([]), [pick, setPick] = useState('');
  const load = useCallback(() => axios.get(`/cycles/${cycleId}/attendance`).then(({ data }) => { setData(data); setError(''); }).catch(e => setError(e.response?.data?.error || 'The attendance could not be loaded.')), [cycleId]);
  useEffect(() => { load(); }, [load]);
  const save = async change => {
    try {
      await axios.put(`/cycles/${cycleId}/attendance`, { studentId: cell.student.id, day: cell.day, ...change });
      await load();
      toast.success(change.present === null ? 'Mark cleared' : 'Attendance saved');
    } catch (e) {
      toast.error(e.response?.data?.error || 'The attendance could not be saved.');
      throw e;
    }
  };
  if (error) return <p className="alert-error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading attendance…</p>;
  const total = data.records.length, present = data.records.filter(r => r.present).length;
  const warned = data.students.filter(s => data.records.filter(r => r.studentId === s.id && !r.present).length >= ABSENCE_WARNING).length;
  const exporting = async kind => {
    try {
      const m = await import('../../utils/attendanceExport');
      await (kind === 'pdf' ? m.downloadAttendancePdf(data) : m.downloadAttendanceExcel(data));
    } catch { toast.error('The attendance sheet could not be exported.'); }
  };
  return <div className="cycle-attendance detail-fade">
    <div className="attendance-toolbar">
      <p>{data.days.length} day{data.days.length === 1 ? '' : 's'} taken{total ? ` · ${Math.round((present / total) * 100)}% attendance` : ''}{data.canEdit ? '. Click a cell to set or correct it.' : '.'}</p>
      <div className="attendance-exports"><button type="button" className="btn-secondary export-format-pdf" onClick={() => exporting('pdf')}><Download size={15} />Export PDF</button><button type="button" className="btn-secondary export-format-excel" onClick={() => exporting('excel')}><FileSpreadsheet size={15} />Export Excel</button></div>
    </div>
    {warned > 0 && <p className="attendance-warning"><AlertTriangle size={15} />{warned} student{warned === 1 ? ' has' : 's have'} {ABSENCE_WARNING} or more absences in this cycle.</p>}
    {data.canEdit && <form className="attendance-add-day" onSubmit={e => { e.preventDefault(); if (pick && pick <= data.today) { setExtraDays(d => [...new Set([...d, pick])]); setPick(''); } }}>
      <DateInput className="input-field" aria-label="Day to take attendance for" max={data.today} value={pick} onChange={e => setPick(e.target.value)} />
      <button className="btn-secondary" disabled={!pick || pick > data.today}><CalendarPlus size={15} />Take attendance for a day</button>
    </form>}
    <AttendanceGrid students={data.students} days={data.days} records={data.records} today={data.today} extraDays={extraDays} onCell={data.canEdit ? (student, day, record) => setCell({ student, day, record }) : undefined} />
    {cell && <CellDialog cell={cell} onClose={() => setCell(null)} onSave={save} />}
  </div>;
}
