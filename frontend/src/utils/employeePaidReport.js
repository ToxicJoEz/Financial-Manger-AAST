// One employee's salary report as a PDF (English): processing, paid and owed salary, each optional, for a chosen
// period, with a subtotal per section and the totals at the end. Rows always show the cycle, its type and branch,
// its dates, hours × rate, the payment batch and the payment date.
const SECTIONS = [
  ['PROCESSING', 'Processing salary', 'In a payment batch, not paid out yet'],
  ['PAID', 'Paid salary', 'Paid out, by actual payment date'],
  ['OWED', 'Owed salary', 'Earned on finished cycles, not in a payment batch yet']
];
// Explicit line heights everywhere: the PDF renderer (html2canvas) pushes text down inside cells when the line height
// is left to the browser, so every box sets its own and centres its text vertically.
export const REPORT_STYLE = `
    .r,.r *{box-sizing:border-box;line-height:1.25;margin:0}
    .r{font-family:Arial,Helvetica,sans-serif;color:#172338;padding:16px 20px;font-size:11px;background:#fff}
    .head{display:flex;align-items:flex-end;justify-content:space-between;padding-bottom:10px;border-bottom:2px solid #1d2c48;margin-bottom:12px}
    .brand{color:#4c65eb;font-size:9.5px;font-weight:bold;letter-spacing:.12em;text-transform:uppercase;margin-bottom:4px}
    .r h1{font-size:21px;font-weight:bold;color:#1d2c48}
    .head .stamp{color:#6b7b95;font-size:10px;text-align:right}
    .facts{display:table;width:100%;table-layout:fixed;border:1px solid #dbe2ee;border-radius:8px;background:#f8fafd;margin-bottom:16px}
    .facts .line{display:table-row} .facts .f{display:table-cell;padding:8px 12px;vertical-align:middle}
    .facts span{display:block;color:#6b7b95;font-size:8.5px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:3px} .facts b{display:block;font-size:11.5px;color:#1d2c48;text-align:left}
    .sec{margin-bottom:16px} .sec-title{white-space:nowrap;line-height:20px;margin-bottom:6px}
    .sec-title b{font-size:13px;line-height:20px;margin-right:8px} .sec-title i{font-style:normal;color:#6b7b95;font-size:9.5px;line-height:20px}
    .sec-processing .sec-title b{color:#5b34b8} .sec-paid .sec-title b{color:#12703f} .sec-owed .sec-title b{color:#8a4300}
    table{width:100%;border-collapse:collapse;table-layout:fixed}
    th,td{height:28px;padding:0 8px;vertical-align:middle;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    th{background:#1d2c48;color:#fff;font-size:9px;font-weight:bold;text-transform:uppercase;letter-spacing:.04em}
    td{border-bottom:1px solid #e3e8f2;font-size:10.5px} table.odd td{background:#f8fafd} table,.keep,.facts,.totals{page-break-inside:avoid}
    .num{text-align:right} .cycle{font-weight:bold;color:#1d2c48} .amount{font-weight:bold;color:#1d2c48}
    .empty{color:#8a98ae;text-align:center;font-style:italic}
    table.foot td{height:30px;font-weight:bold;background:#eef2ff;border-top:1.5px solid #c9d7fb;border-bottom:0;color:#1d2c48}
    .totals{width:320px;margin-left:auto;margin-top:4px;border:1px solid #dbe2ee;border-radius:8px;overflow:hidden}
    .totals .t{display:table;width:100%;table-layout:fixed;height:30px;border-bottom:1px solid #e3e8f2;font-size:11px}
    .totals .t span,.totals .t b{display:table-cell;vertical-align:middle;padding:0 12px} .totals .t b{text-align:right}
    .totals .t b{color:#1d2c48} .totals .grand{height:38px;background:#1d2c48;color:#fff;font-size:13px;font-weight:bold;border:0}
    .totals .grand b{color:#fff}`;

export const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const date = value => (value ? new Date(value).toLocaleDateString('en-GB', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');
export const egp = minor => (minor / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

// Which date places a row in the period: paid on the actual payment date, processing on the day its batch started,
// owed on the cycle's end date.
const dateOf = row => (row.status === 'PAID' ? row.paidAt : row.status === 'PROCESSING' ? row.processingSince : row.earnedAt);
export function inPeriod(row, period) {
  if (!period?.from && !period?.to) return true;
  const d = dateOf(row);
  if (!d) return false;
  const day = new Date(d).toISOString().slice(0, 10);
  return (!period.from || day >= period.from) && (!period.to || day <= period.to);
}

export async function downloadEmployeeSalaryReport({ report, include, period, generatedBy, preview = false }) {
  const chosen = SECTIONS.filter(([key]) => include[key]);
  if (!chosen.length) throw new Error('Choose at least one kind of salary.');
  const rows = report.rows.filter(r => include[r.status] && inPeriod(r, period));
  const e = report.employee;
  const totals = Object.fromEntries(chosen.map(([key]) => [key, rows.filter(r => r.status === key).reduce((n, r) => n + r.amountMinor, 0)]));
  const grand = Object.values(totals).reduce((a, b) => a + b, 0);
  // Every row is its own one-row table with the same column widths, so the PDF can move a whole row to the next page
  // instead of cutting it in half (page breaks can only be pushed between blocks, not between rows of one table).
  // A section's title, column headings and first row are kept together.
  const cols = '<colgroup><col style="width:22%"><col style="width:7%"><col style="width:8%"><col style="width:8.5%"><col style="width:8.5%"><col style="width:10.5%"><col style="width:16.5%"><col style="width:9.5%"><col style="width:9.5%"></colgroup>';
  const block = (cls, row) => `<table class="${cls}">${cols}<tr>${row}</tr></table>`;
  const section = ([key, title, note]) => {
    const list = rows.filter(r => r.status === key);
    const lines = list.length
      ? list.map((r, i) => block('line' + (i % 2 ? ' odd' : ''), `<td class="cycle">${escape(r.cycle)}</td><td>${r.type}${r.isOnline ? ' · Online' : ''}</td><td>${escape(r.branch)}</td><td>${date(r.startDate)}</td><td>${date(r.endDate)}</td><td class="num">${r.hours} h × ${egp(Math.round(r.rate * 100))}</td><td>${escape(r.batch || '—')}</td><td>${key === 'PAID' ? date(r.paidAt) : key === 'PROCESSING' ? 'Started ' + date(r.processingSince) : '—'}</td><td class="num amount">${egp(r.amountMinor)}</td>`))
      : [block('line', `<td colspan="9" class="empty">No ${title.toLowerCase()} in this period.</td>`)];
    const heading = `<div class="sec-title"><b>${title}</b><i>${list.length} cycle${list.length === 1 ? '' : 's'} · ${note}</i></div>`
      + block('cols', '<th>Cycle</th><th>Type</th><th>Branch</th><th>Start</th><th>End</th><th class="num">Hours × rate</th><th>Payment batch</th><th>Payment date</th><th class="num">Amount (EGP)</th>');
    return `<section class="sec sec-${key.toLowerCase()}"><div class="keep">${heading}${lines[0]}</div>${lines.slice(1).join('')}`
      + block('foot', `<td colspan="8">Total ${title.toLowerCase()}</td><td class="num">${egp(totals[key])}</td>`) + '</section>';
  };

  const element = document.createElement('div');
  element.innerHTML = `<style>${REPORT_STYLE}</style><div class="r">
    <div class="head"><div><div class="brand">AAST · International Examination Centre</div><h1>Salary report</h1></div><div class="stamp">Generated ${date(new Date())}<br>by ${escape(generatedBy || '—')}</div></div>
    <div class="facts">
      <div class="line"><div class="f"><span>Employee</span><b>${escape(e.name)}</b></div><div class="f"><span>Employee ID</span><b>${escape(e.employeeId || '—')}</b></div><div class="f"><span>Branches</span><b>${escape(String(e.branches || '').split(',').filter(Boolean).join(', ') || '—')}</b></div><div class="f"><span>Phone</span><b>${escape(e.mobile || '—')}</b></div></div>
      <div class="line"><div class="f"><span>Period</span><b>${escape(period?.label || 'Lifetime')}</b></div><div class="f"><span>Includes</span><b>${chosen.map(([, t]) => t.replace(' salary', '')).join(', ')}</b></div><div class="f"><span>Cycles</span><b>${rows.length}</b></div><div class="f"><span>Grand total</span><b>${egp(grand)} EGP</b></div></div>
    </div>
    ${chosen.map(section).join('')}
    <div class="totals">${chosen.map(([key, title]) => `<div class="t"><span>Total ${title.replace(' salary', '').toLowerCase()}</span><b>${egp(totals[key])} EGP</b></div>`).join('')}<div class="t grand"><span>Grand total</span><b>${egp(grand)} EGP</b></div></div>
  </div>`;
  if (preview) return element;
  await savePdf(element, `Salary_report_${e.employeeId || e.id}_${(period?.label || 'Lifetime').replace(/[^\w]+/g, '_')}.pdf`);
}

// Saves a report as an A4 landscape PDF. Rows, headings, the details box and the totals are never cut across pages.
export async function savePdf(element, filename) {
  const { default: html2pdf } = await import('html2pdf.js');
  await html2pdf().set({ margin: 0.35, filename, image: { type: 'jpeg', quality: 0.96 }, html2canvas: { scale: 2 }, jsPDF: { unit: 'in', format: 'a4', orientation: 'landscape' }, pagebreak: { mode: ['css', 'legacy'], avoid: ['.head', '.facts', '.emp', '.keep', 'table', '.totals'] } }).from(element).save();
}
