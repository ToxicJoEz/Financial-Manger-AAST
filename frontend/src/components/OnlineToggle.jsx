import { Globe } from 'lucide-react';

// Marks a cycle or a placement test as online. It still belongs to its branch.
export default function OnlineToggle({ checked, onChange, hint = 'Taught online. No room needed.', disabled }) {
  return <label className={'online-toggle' + (checked ? ' is-on' : '')}>
    <Globe size={18} aria-hidden="true" />
    <span><strong>Online</strong><small>{hint}</small></span>
    <input type="checkbox" role="switch" disabled={disabled} checked={Boolean(checked)} onChange={e => onChange(e.target.checked)} />
    <i aria-hidden="true" />
  </label>;
}
