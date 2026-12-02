import { Globe } from 'lucide-react';

// "Online" for cycles and tests taken online; normal ones show nothing.
export function OnlineBadge() {
  return <span className="online-course-badge"><Globe size={12} aria-hidden="true" />Online</span>;
}

// Group or Private, then Online when the cycle is online.
export default function PrivateBadge({ record }) {
  if (!record) return null;
  const isPrivate = Boolean(record.isPrivate || record.parentCourse?.isPrivate);
  return <>
    {isPrivate ? (
      <span className="private-course-badge">
        <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', backgroundColor: '#7c3aed', marginInlineEnd: 4 }} />
        Private
      </span>
    ) : (
      <span className="group-course-badge">
        <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', backgroundColor: '#047857', marginInlineEnd: 4 }} />
        Group
      </span>
    )}
    {record.isOnline && <OnlineBadge />}
  </>;
}
