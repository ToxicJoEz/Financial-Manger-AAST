import { useContext, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { FileText, Download } from 'lucide-react';
import Dialog from './Dialog';
import { AuthContext } from '../context/AuthContext';
import { fullName } from '../utils/people';
import { downloadEmployeeSalaryReport, inPeriod } from '../utils/employeePaidReport';
import '../styles/_salaryReport.scss';

// Choose what goes into an employee's salary report PDF: which salary (paid is on by default) and which period.
const KINDS = [
  ['PAID', 'Paid salary', 'Paid out, by actual payment date'],
  ['PROCESSING', 'Processing salary', 'In a payment batch, not paid out yet'],
  ['OWED', 'Owed salary', 'Finished cycles not in a payment batch yet']
];
const egp = minor => (minor / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
const thisYear = String(new Date().getFullYear()), thisMonth = new Date().toISOString().slice(0, 7);
const monthLabel = m => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const lastDay = m => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);

export default function SalaryReportDialog({ employee, onClose }) {
  const { user } = useContext(AuthContext);
  const [report, setReport] = useState(null), [error, setError] = useState('');
  const [include, setInclude] = useState({ PAID: true, PROCESSING: false, OWED: false });
  const [mode, setMode] = useState('lifetime'), [month, setMonth] = useState(thisMonth), [year, setYear] = useState(thisYear), [from, setFrom] = useState(thisMonth), [to, setTo] = useState(thisMonth);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    axios.get(`/employees/${employee.id}/salary-report`, { signal: controller.signal }).then(({ data }) => setReport(data)).catch(e => { if (!controller.signal.aborted) setError(e.response?.data?.error || 'The salary data could not be loaded.'); });
    return () => controller.abort();
  }, [employee.id]);
  // The chosen period as dates, plus its name for the report.
  const period = useMemo(() => {
    if (mode === 'month') return { from: month + '-01', to: lastDay(month), label: monthLabel(month) };
    if (mode === 'year') return { from: year + '-01-01', to: year + '-12-31', label: year };
    if (mode === 'range') { const a = from <= to ? from : to, b = from <= to ? to : from; return { from: a + '-01', to: lastDay(b), label: a === b ? monthLabel(a) : `${monthLabel(a)} – ${monthLabel(b)}` }; }
    return { label: 'Lifetime' };
  }, [mode, month, year, from, to]);
  // A preview of each section's total for the chosen period.
  const totals = useMemo(() => Object.fromEntries(KINDS.map(([key]) => [key, (report?.rows || []).filter(r => r.status === key && inPeriod(r, period))])), [report, period]);
  const chosen = KINDS.filter(([key]) => include[key]);
  const grand = chosen.reduce((n, [key]) => n + totals[key].reduce((s, r) => s + r.amountMinor, 0), 0);
  async function download() {
    setBusy(true);
    try { await downloadEmployeeSalaryReport({ report, include, period, generatedBy: fullName(user) }); toast.success('Salary report downloaded'); }
    catch (e) { toast.error(e.message || 'The report could not be created.'); }
    finally { setBusy(false); }
  }
  return <Dialog title="Salary report" onClose={busy ? () => {} : onClose}>
    <div className="modal-content card salary-report-dialog">
      <h3><FileText size={18} />Salary report · <span dir="auto">{employee.name}</span></h3>
      <p className="muted">{employee.employeeId ? 'ID ' + employee.employeeId + ' · ' : ''}Choose what to include. Employee details, cycles and totals are always in the report.</p>
      <div className="salary-report-kinds" role="group" aria-label="Salary to include">{KINDS.map(([key, label, note]) => {
        const list = totals[key] || [];
        return <label key={key} className={'salary-toggle tone-' + key.toLowerCase() + (include[key] ? ' is-on' : '')}>
          <input type="checkbox" role="switch" checked={include[key]} onChange={e => setInclude(x => ({ ...x, [key]: e.target.checked }))} />
          <span className="salary-toggle-switch" aria-hidden="true" />
          <span className="salary-toggle-text"><strong>{label}</strong><small>{note}</small></span>
          <span className="salary-toggle-sum">{report ? <><b>{egp(list.reduce((s, r) => s + r.amountMinor, 0))}</b> EGP<small>{list.length} cycle{list.length === 1 ? '' : 's'}</small></> : '…'}</span>
        </label>;
      })}</div>
      <div className="salary-report-period"><span className="salary-report-label">Period</span>
        <div className="period-modes" role="group" aria-label="Period">{[['lifetime', 'Lifetime'], ['month', 'Month'], ['year', 'Year'], ['range', 'Range']].map(([v, l]) => <button key={v} type="button" className={mode === v ? 'active' : ''} aria-pressed={mode === v} onClick={() => setMode(v)}>{l}</button>)}</div>
        {mode === 'month' && <input className="input-field" type="month" aria-label="Month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} />}
        {mode === 'year' && <select className="input-field" aria-label="Year" value={year} onChange={e => setYear(e.target.value)}>{[0, 1, 2, 3, 4].map(n => String(Number(thisYear) - n)).map(y => <option key={y}>{y}</option>)}</select>}
        {mode === 'range' && <span className="salary-report-range"><input className="input-field" type="month" aria-label="From month" value={from} onChange={e => e.target.value && setFrom(e.target.value)} /><span>to</span><input className="input-field" type="month" aria-label="To month" value={to} onChange={e => e.target.value && setTo(e.target.value)} /></span>}
      </div>
      <div className="salary-report-total"><span>Grand total · {period.label}</span><b>{report ? egp(grand) + ' EGP' : '…'}</b></div>
      {error && <p className="alert-error" role="alert">{error}</p>}
      {!chosen.length && <p className="alert-error">Turn on at least one kind of salary.</p>}
      <div className="payment-entry-actions"><button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={busy || !report || !chosen.length} onClick={download}><Download size={15} />{busy ? 'Preparing…' : 'Download PDF'}</button></div>
    </div>
  </Dialog>;
}
