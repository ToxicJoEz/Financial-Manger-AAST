import { REPORT_STYLE, escape, date, egp, savePdf } from './employeePaidReport';

// One payment batch as a detailed PDF (English): the batch's details, then each employee in turn with the cycles the payment covers (Group / Private, branch, start and end dates, hours × rate,
// the payment date and the amount) and their total. details comes from GET /finances/runs/:runId/details.
const cols = '<colgroup><col style="width:25%"><col style="width:7%"><col style="width:9%"><col style="width:8.5%"><col style="width:8.5%"><col style="width:11%"><col style="width:20%"><col style="width:11%"></colgroup>';
const block = (cls, row) => `<table class="${cls}">${cols}<tr>${row}</tr></table>`;
const STATUS = { PAID: ['Paid', 'paid'], PROCESSING: ['Payment processing', 'processing'], MIXED: ['Partly paid', 'mixed'] };
const EXTRA_STYLE = `
    .emp{margin-top:18px;border:1.5px solid #c3cde0;border-radius:10px;padding:14px 14px 0;overflow:hidden}
    .emp table.foot{margin:0 -14px;width:calc(100% + 28px)} .emp table.foot td{padding-left:22px;padding-right:22px}
    .emp-head{display:table;width:100%;table-layout:fixed;padding-bottom:10px}
    .emp-head>div{display:table-cell;vertical-align:bottom}
    .emp-head .of{color:#4c65eb;font-size:9.5px;font-weight:bold;letter-spacing:.12em;text-transform:uppercase;margin-bottom:5px}
    .emp-head h2{font-size:19px;font-weight:bold;color:#1d2c48;line-height:24px}
    .emp-head p{color:#6b7b95;font-size:10.5px;margin-top:4px}
    .emp-head .sum{text-align:right;width:190px} .emp-head .sum span{display:block;color:#6b7b95;font-size:9px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:3px}
    .emp-head .sum b{font-size:17px;color:#1d2c48}
    .tag{display:inline-block;height:18px;line-height:18px;padding:0 8px;border-radius:9px;font-size:9px;font-weight:bold;text-transform:uppercase;letter-spacing:.04em;margin-left:8px;vertical-align:middle}
    .tag-paid{background:#e7f6ee;color:#12703f} .tag-processing{background:#f0eafd;color:#5b34b8} .tag-mixed{background:#fff3df;color:#8a4300} .totals.end{margin-top:22px}
    .kind{font-weight:bold} .kind-group{color:#075c45} .kind-private{color:#5429b8}
    .cycle small{color:#6b7b95;font-weight:normal;font-size:9.5px}
    .rt{display:inline-block;height:17px;line-height:17px;padding:0 7px;border-radius:9px;font-size:8.5px;font-weight:bold;text-transform:uppercase;letter-spacing:.03em;margin-right:6px;vertical-align:middle}
    .rt-paid{background:#e7f6ee;color:#12703f} .rt-processing{background:#f0eafd;color:#5b34b8}
    table.line.is-paid td.cycle{border-left:3px solid #16a34a} table.line.is-processing td.cycle{border-left:3px solid #7c3aed}
    table.band td{height:26px;font-size:10.5px;font-weight:bold;border-bottom:0}
    table.band-paid td{background:#e7f6ee;color:#12703f} table.band-processing td{background:#f0eafd;color:#5b34b8}
    table.band i{font-style:normal;font-weight:normal;margin-left:6px}
    .emp-head p b{font-weight:bold} .emp-head p .is-paid{color:#12703f} .emp-head p .is-processing{color:#5b34b8}`;

// A private student's first name only: their first Arabic name when the name has one, otherwise the first word.
const ARABIC = /[؀-ۿ]/;
const firstName = full => {
  const words = String(full || '').trim().split(/\s+/).filter(Boolean);
  return words.find(w => ARABIC.test(w)) || words[0] || '';
};

export async function downloadBatchDetailReport({ details, generatedBy, preview = false }) {
  // Paid: the actual payment date. Processing: the day the payment was issued.
  const paymentDate = p => (p.status === 'PAID' ? 'Paid ' + date(p.actualPaymentDate) : 'Issued ' + date(p.initiatedDate));
  const dayOf = p => date(p.status === 'PAID' ? p.actualPaymentDate : p.initiatedDate);
  // One page per employee: an employee can have several payments in a batch, so their cycles are put together and
  // each row keeps its own payment's date. Only paid and processing payments are reported.
  const byEmployee = new Map();
  for (const p of details.payments.filter(x => ['PAID', 'PROCESSING'].includes(x.status) && x.earnings.length)) {
    const emp = byEmployee.get(p.instructorId) || { name: p.name, employeeId: p.employeeId, statuses: new Set(), dates: new Set(), earnings: [] };
    emp.statuses.add(p.status);
    emp.dates.add(paymentDate(p));
    emp.employeeId ||= p.employeeId;
    emp.earnings.push(...p.earnings.map(e => ({ ...e, paymentDate: paymentDate(p), day: dayOf(p), status: p.status })));
    byEmployee.set(p.instructorId, emp);
  }
  const payments = [...byEmployee.values()].map(emp => ({
    ...emp,
    status: emp.statuses.size > 1 ? 'MIXED' : [...emp.statuses][0],
    earnings: emp.earnings.sort((a, b) => a.cycle.localeCompare(b.cycle))
  }));
  if (!payments.length) throw new Error('This batch has no payments to report.');
  const sum = list => list.reduce((n, e) => n + e.amountMinor, 0);
  const totalOf = status => payments.reduce((n, p) => n + sum(p.earnings.filter(e => e.status === status)), 0);
  const grand = payments.reduce((n, p) => n + sum(p.earnings), 0);
  const cycles = payments.reduce((n, p) => n + p.earnings.length, 0);
  // Paid on one day, or from the first to the last payment day when employees were paid on different days.
  const paidDays = [...new Set(details.payments.filter(p => p.status === 'PAID' && p.actualPaymentDate).map(p => new Date(p.actualPaymentDate).toISOString().slice(0, 10)))].sort();
  const paidDates = paidDays.length > 1 ? `${date(paidDays[0])} – ${date(paidDays[paidDays.length - 1])}` : paidDays.length ? date(paidDays[0]) : 'Not paid yet';
  const state = payments.every(p => p.status === 'PAID') ? 'Paid' : payments.every(p => p.status === 'PROCESSING') ? 'Payment processing' : 'Partly paid';
  const KINDS = [['PAID', 'Paid', 'paid'], ['PROCESSING', 'Payment processing', 'processing']];
  const employeePage = p => {
    const [label, tone] = STATUS[p.status] || [p.status, 'processing'];
    const when = p.dates.size === 1 ? [...p.dates][0] : null;
    const mixed = p.status === 'MIXED';
    // Every row says whether it is paid or still in payment processing, with its date.
    const row = (e, i) => {
      const students = e.students.map(firstName).filter(Boolean);
      const [, kindLabel, kindTone] = KINDS.find(([k]) => k === e.status);
      return block(`line is-${kindTone}` + (i % 2 ? ' odd' : ''), `<td class="cycle">${escape(e.cycle)}${students.length ? ` <small>· ${escape(students.join(', '))}</small>` : ''}</td><td class="kind kind-${e.type.toLowerCase()}">${e.type}${e.isOnline ? ' · Online' : ''}</td><td>${escape(e.branch)}</td><td>${date(e.startDate)}</td><td>${date(e.endDate)}</td><td class="num">${e.hours} h × ${egp(Math.round(e.rate * 100))}</td><td><span class="rt rt-${kindTone}">${kindLabel}</span>${e.day}</td><td class="num amount">${egp(e.amountMinor)}</td>`);
    };
    // Partly paid: one table, the paid cycles first and then the ones still in payment processing, each under a band.
    const parts = mixed
      ? KINDS.map(([key, kindLabel, kindTone]) => {
          const list = p.earnings.filter(e => e.status === key);
          if (!list.length) return [];
          const days = [...new Set(list.map(e => e.day))].join(', ');
          return [
            block(`band band-${kindTone}`, `<td colspan="8">${kindLabel}<i>· ${list.length} cycle${list.length === 1 ? '' : 's'} · ${key === 'PAID' ? 'paid' : 'issued'} ${days}</i></td>`),
            ...list.map(row)
          ];
        }).flat()
      : p.earnings.map(row);
    const split = mixed ? KINDS.map(([key, kindLabel, kindTone]) => `<b class="is-${kindTone}">${egp(sum(p.earnings.filter(e => e.status === key)))} EGP ${key === 'PAID' ? 'paid' : 'in payment processing'}</b>`).join(' · ') : '';
    const head = `<div class="emp-head"><div><h2>${escape(p.name)}<span class="tag tag-${tone}">${label}</span></h2><p>${p.employeeId ? 'Employee ID ' + escape(p.employeeId) + ' · ' : ''}${p.earnings.length} cycle${p.earnings.length === 1 ? '' : 's'}${mixed ? ' · ' + split : when ? ' · ' + when : ''}</p></div><div class="sum"><span>Total</span><b>${egp(sum(p.earnings))} EGP</b></div></div>`;
    const columns = block('cols', '<th>Cycle</th><th>Type</th><th>Branch</th><th>Start</th><th>End</th><th class="num">Hours × rate</th><th>Payment</th><th class="num">Amount (EGP)</th>');
    // The header, column names and the first line (with its group band) stay together on a page.
    const first = mixed ? 2 : 1;
    return `<section class="emp"><div class="keep">${head}${columns}${parts.slice(0, first).join('')}</div>${parts.slice(first).join('')}`
      + block('foot', `<td colspan="7">Total for ${escape(p.name)}</td><td class="num">${egp(sum(p.earnings))}</td>`) + '</section>';
  };
  const paid = totalOf('PAID'), processing = totalOf('PROCESSING');
  const element = document.createElement('div');
  element.innerHTML = `<style>${REPORT_STYLE}${EXTRA_STYLE}</style><div class="r">
    <div class="head"><div><div class="brand">AAST · International Examination Centre</div><h1>${escape(details.run.label)} · details</h1></div><div class="stamp">Generated ${date(new Date())}<br>by ${escape(generatedBy || '—')}</div></div>
    <div class="facts">
      <div class="line"><div class="f"><span>Batch</span><b>${escape(details.run.label)}</b></div><div class="f"><span>Status</span><b>${state}</b></div><div class="f"><span>Issue date</span><b>${date(details.run.initiatedDate)}</b></div><div class="f"><span>Payment date</span><b>${paidDates}</b></div></div>
      <div class="line"><div class="f"><span>Employees</span><b>${payments.length}</b></div><div class="f"><span>Cycles</span><b>${cycles}</b></div><div class="f"><span>Branches</span><b>${escape([...new Set(payments.flatMap(p => p.earnings.map(e => e.branch)))].sort().join(', '))}</b></div><div class="f"><span>Generated by</span><b>${escape(generatedBy || '—')}</b></div></div>
    </div>
    ${payments.map(employeePage).join('')}
    <div class="totals end">${paid && processing ? `<div class="t"><span>Total paid</span><b>${egp(paid)} EGP</b></div><div class="t"><span>Total in payment processing</span><b>${egp(processing)} EGP</b></div>` : ''}<div class="t"><span>Employees · cycles</span><b>${payments.length} · ${cycles}</b></div><div class="t grand"><span>Batch total</span><b>${egp(grand)} EGP</b></div></div>
  </div>`;
  if (preview) return element;
  await savePdf(element, `${details.run.label.replace(/[^\w]+/g, '_')}_details.pdf`);
}
