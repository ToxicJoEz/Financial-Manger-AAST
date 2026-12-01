import { REPORT_STYLE, escape, date, savePdf } from './employeePaidReport';

// A cycle's attendance sheet as a PDF or an Excel file: students down, days across, each student's totals, and
// (in Excel) every note on its own sheet. data comes from GET /cycles/:id/attendance.
const dayHead = day => new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const fileBase = data => `Attendance_${data.cycle.name.replace(/[^\w]+/g, '_')}`;
export const ABSENCE_WARNING = 3;
function summarise(data) {
  const byKey = new Map(data.records.map(r => [r.studentId + '|' + r.day, r]));
  return data.students.map(s => {
    const marks = data.days.map(d => byKey.get(s.id + '|' + d) || null);
    const present = marks.filter(m => m?.present).length, absent = marks.filter(m => m && !m.present).length;
    return { student: s, marks, present, absent, rate: present + absent ? Math.round((present / (present + absent)) * 100) : null };
  });
}

export async function downloadAttendancePdf(data) {
  const rows = summarise(data);
  // Twelve days per table so wide sheets stay readable; the totals come last.
  const chunks = [];
  for (let i = 0; i < Math.max(data.days.length, 1); i += 12) chunks.push(data.days.slice(i, i + 12).map((d, j) => [d, i + j]));
  const grid = chunks.map(chunk => `<table class="att">
    <thead><tr><th class="name">Student</th>${chunk.map(([d]) => `<th>${escape(dayHead(d))}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(r => `<tr><td class="name">${escape(r.student.name)}${r.student.left ? ' <small>(left)</small>' : ''}</td>${chunk.map(([, idx]) => { const m = r.marks[idx]; return `<td class="${m ? (m.present ? 'p' : 'a') : ''}">${m ? (m.present ? '✓' : '✗') : ''}</td>`; }).join('')}</tr>`).join('')}</tbody>
  </table>`).join('');
  const totals = `<table class="att totals-table"><thead><tr><th class="name">Student</th><th>Attended</th><th>Absent</th><th>Attendance</th></tr></thead>
    <tbody>${rows.map(r => `<tr class="${r.absent >= ABSENCE_WARNING ? 'warn' : ''}"><td class="name">${escape(r.student.name)}</td><td>${r.present}</td><td>${r.absent}${r.absent >= ABSENCE_WARNING ? ' ⚠' : ''}</td><td>${r.rate == null ? '—' : r.rate + '%'}</td></tr>`).join('')}</tbody></table>`;
  const style = `${REPORT_STYLE}
    table.att{margin-bottom:14px} table.att th,table.att td{height:24px;padding:0 6px;text-align:center;font-size:10px}
    table.att th.name,table.att td.name{text-align:left;width:190px} table.att td.p{color:#0d6b5b;background:#ecf8f3;font-weight:bold}
    table.att td.a{color:#a8402a;background:#fdf1ec;font-weight:bold} table.att tr{page-break-inside:avoid} tr.warn td{background:#fff4e0}
    .totals-table{width:60%} h3{font-size:13px;margin:6px 0 8px;color:#1d2c48}`;
  const element = document.createElement('div');
  element.innerHTML = `<style>${style}</style><div class="r">
    <div class="head"><div><div class="brand">AAST · International Examination Centre</div><h1>Attendance · ${escape(data.cycle.name)}</h1></div><div class="stamp">Generated ${date(new Date())}</div></div>
    <div class="facts"><div class="line"><div class="f"><span>Branch</span><b>${escape(data.cycle.branch)}</b></div><div class="f"><span>Dates</span><b>${date(data.cycle.startDate)} – ${date(data.cycle.endDate)}</b></div><div class="f"><span>Days taken</span><b>${data.days.length}</b></div><div class="f"><span>Students</span><b>${data.students.length}</b></div></div></div>
    ${data.days.length ? grid : '<p>No attendance taken yet.</p>'}
    <h3>Totals</h3>${totals}
  </div>`;
  await savePdf(element, fileBase(data) + '.pdf');
}

export async function downloadAttendanceExcel(data) {
  const { default: ExcelJS } = await import('exceljs');
  const rows = summarise(data);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Attendance', { views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }] });
  sheet.addRow(['Student', ...data.days.map(dayHead), 'Attended', 'Absent', 'Attendance %']);
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D2C48' } };
  for (const r of rows) {
    const row = sheet.addRow([r.student.name + (r.student.left ? ' (left)' : ''), ...r.marks.map(m => (m ? (m.present ? 'Present' : 'Absent') : '')), r.present, r.absent, r.rate == null ? '' : r.rate]);
    r.marks.forEach((m, i) => {
      if (!m) return;
      const cell = row.getCell(i + 2);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: m.present ? 'FFE3F5EF' : 'FFFDEEE9' } };
      cell.font = { color: { argb: m.present ? 'FF0D6B5B' : 'FFA8402A' }, bold: true };
      if (m.note) cell.note = m.note;
    });
    if (r.absent >= ABSENCE_WARNING) row.getCell(data.days.length + 3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE2B3' } };
  }
  sheet.getColumn(1).width = 32;
  for (let i = 2; i <= data.days.length + 4; i++) sheet.getColumn(i).width = 13;
  const notes = book.addWorksheet('Notes');
  notes.addRow(['Day', 'Student', 'Mark', 'Note']);
  notes.getRow(1).font = { bold: true };
  const nameOf = id => data.students.find(s => s.id === id)?.name || '';
  for (const r of [...data.records].filter(r => r.note).sort((a, b) => a.day.localeCompare(b.day))) notes.addRow([r.day, nameOf(r.studentId), r.present ? 'Present' : 'Absent', r.note]);
  [14, 32, 10, 60].forEach((w, i) => { notes.getColumn(i + 1).width = w; });
  const blob = new Blob([await book.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = fileBase(data) + '.xlsx';
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
