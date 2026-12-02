import { Badge } from '@fluentui/react-components';
import type { ChangeStatus, Verdict } from '../../api';

const STATUS: Record<ChangeStatus, { label: string; color: 'success' | 'danger' | 'informative' | 'warning' }> = {
  added: { label: 'Added', color: 'success' },
  removed: { label: 'Removed', color: 'danger' },
  modified: { label: 'Modified', color: 'informative' },
  renamed: { label: 'Renamed', color: 'warning' },
};

const VERDICT: Record<Verdict, { label: string; title: string; color: 'brand' | 'subtle' }> = {
  real: { label: 'Real change', title: 'At least one change that no noise rule explains', color: 'brand' },
  noise: { label: 'Format only', title: 'Every change matches a noise rule', color: 'subtle' },
  same: { label: 'Same content', title: 'Only ignored keys (type hashes and similar) differ', color: 'subtle' },
};

export function StatusBadge({ status }: { status: ChangeStatus }) {
  const s = STATUS[status];
  return (
    <Badge appearance="tint" size="small" color={s.color}>
      {s.label}
    </Badge>
  );
}

export function VerdictBadge({ verdict }: { verdict: Verdict | null }) {
  if (!verdict) return null;
  const v = VERDICT[verdict];
  return (
    <Badge appearance={verdict === 'real' ? 'filled' : 'outline'} size="small" color={v.color} title={v.title}>
      {v.label}
    </Badge>
  );
}
