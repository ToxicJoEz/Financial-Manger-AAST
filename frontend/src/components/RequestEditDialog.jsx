import { useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import { Pencil } from 'lucide-react';
import Dialog from './Dialog';
import EmployeeChoice from './EmployeeChoice';

// Whoever sent an employee request changes it while it waits: another employee, or other hours to close.
export default function RequestEditDialog({ request, course, onClose, onSaved }) {
  const closing = request.type === 'CLOSE_HOURS';
  const [employees, setEmployees] = useState([]), [instructorId, setInstructorId] = useState(request.instructorId || '');
  const [hours, setHours] = useState(String(request.hours ?? '')), [saving, setSaving] = useState(false);
  useEffect(() => {
    if (closing) return;
    axios.get('/instructors', { params: { picker: 1 } }).then(({ data }) => setEmployees(data)).catch(() => {});
  }, [closing]);
  async function save(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await axios.put('/assignments/' + request.id, closing ? { hours } : { instructorId });
      toast.success('Request changed');
      window.dispatchEvent(new Event('assignments-updated'));
      onSaved?.();
      onClose();
    } catch (err) {
      toast.error(err.response?.data?.error || 'The request could not be changed.');
    } finally { setSaving(false); }
  }
  return <Dialog title="Change request" onClose={saving ? () => {} : onClose}>
    <form className="modal-content card max-w-md w-full" onSubmit={save}>
      <h3 className="flex items-center gap-2"><Pencil size={17} />Change your request</h3>
      <p className="muted">{course.name} · it still waits for the main mod.</p>
      {closing
        ? <label className="input-label">Close at (hours)<input className="input-field" type="number" min="0.25" step="0.25" required value={hours} onChange={e => setHours(e.target.value)} /></label>
        : <label className="input-label">Employee<EmployeeChoice employees={employees} courseId={course.parentCourseId} courseName={course.parentCourse?.name} exclude={course.instructors.map(i => i.instructorId)} value={instructorId} onChange={setInstructorId} required /></label>}
      <div className="payment-entry-actions"><button type="button" className="btn-secondary" disabled={saving} onClick={onClose}>Cancel</button><button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button></div>
    </form>
  </Dialog>;
}
