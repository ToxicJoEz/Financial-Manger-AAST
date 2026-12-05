import { Clock3, CheckCircle, BookOpen, Plus, Trash2, RotateCcw, Lock, Bell, XCircle } from 'lucide-react';
import PrivateBadge from './PrivateBadge';
import { useNames } from '../context/NamesContext';
import { getBranchColor } from '../utils/branchColors';

// One notification, shown the same way in the bell's dropdown and on the Notifications page: what kind it is, its
// course (with Group / Private, Online and the branch), the message and when.
export const KINDS = {
  REVIEW: { label: 'Course requests', Icon: Clock3, tone: 'review' },
  RESULT: { label: 'Answer', Icon: CheckCircle, tone: 'result' },
  NEW_COURSE: { label: 'New course', Icon: BookOpen, tone: 'new' },
  CYCLE: { label: 'New cycle', Icon: BookOpen, tone: 'review' },
  ASSIGN: { label: 'Add employee', Icon: Plus, tone: 'review' },
  REMOVE: { label: 'Remove employee', Icon: Trash2, tone: 'review' },
  REPLACE: { label: 'Replace employee', Icon: RotateCcw, tone: 'review' },
  CLOSE_HOURS: { label: 'Close hours', Icon: Lock, tone: 'review' },
  OTHER: { label: 'Update', Icon: Bell, tone: 'other' }
};
const STATUS = { PENDING: 'Waiting for you', APPROVED: 'Accepted', REJECTED: 'Rejected', RESOLVED: 'Done' };
const plain = html => new DOMParser().parseFromString(html || '', 'text/html').body.textContent || '';
// Older titles started with "To review:"; the course name already says what it is about.
export const titleOf = n => String(n.title || '').replace(/^To review:\s*/i, '');

export default function NotificationCard({ n, compact = false }) {
  const { nameOf, withNames } = useNames();
  const kind = KINDS[n.action] || KINDS.OTHER;
  const { Icon } = kind;
  const course = n.request?.course;
  const when = new Date(n.createdAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const waiting = n.status === 'PENDING';
  return <div className={`notif-card tone-${kind.tone}${!n.isRead ? ' is-unread' : ''}${compact ? ' is-compact' : ''}`}>
    <span className="notif-icon" aria-hidden="true"><Icon size={compact ? 17 : 19} /></span>
    <div className="notif-body">
      <div className="notif-top">
        <span className="notif-kind">{kind.label}</span>
        {n.status !== 'OTHER' && <span className={`notif-status is-${String(n.status).toLowerCase()}`}>{n.status === 'REJECTED' && <XCircle size={12} />}{STATUS[n.status] || 'Update'}</span>}
        <time dateTime={n.createdAt}>{when}</time>
      </div>
      <strong className="notif-title" dir="auto">{course?.name || titleOf(n)}</strong>
      {course && <div className="notif-tags"><PrivateBadge record={course} />{course.branch && <span className="notif-branch" style={{ '--branch-color': getBranchColor(course.branch) }}>{course.branch}</span>}</div>}
      <p className="notif-message" dir="auto">{withNames(plain(n.message))}</p>
      {!compact && (n.request?.submittedBy?.username || n.resolvedBy) && <div className="notif-people">{n.request?.submittedBy?.username && <span>Asked by <b>{nameOf(n.request.submittedBy.username)}</b></span>}{n.resolvedBy && <span>{waiting ? 'Last by' : 'Decided by'} <b>{nameOf(n.resolvedBy)}</b></span>}</div>}
    </div>
  </div>;
}
