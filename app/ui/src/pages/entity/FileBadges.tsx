// Badges under a file's title (Season N, seasonal item, placeholder, unreferenced, voiced, ...), each with
// what it was read from, plus the speech link between a Conversation and its sound bank.
import { Badge, Caption1, makeStyles, tokens, Tooltip } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { entityBadges } from '../../api';
import { RefChip, type OpenAt } from './RefChip';

const useStyles = makeStyles({
  row: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px' },
  muted: { color: tokens.colorNeutralForeground3 },
});

const COLOR: Record<string, 'brand' | 'warning' | 'danger' | 'informative' | 'subtle' | 'success'> = {
  'Seasonal item': 'brand',
  'Hidden recipe': 'warning',
  Placeholder: 'warning',
  'No strings': 'subtle',
  Encrypted: 'danger',
  'PTR / cheat': 'danger',
  Unreferenced: 'subtle',
  Voiced: 'success',
};

export function FileBadges({ buildId, sno, onOpen }: { buildId: string; sno: number; onOpen: (sno: number, at?: OpenAt) => void }) {
  const styles = useStyles();
  const { data } = useQuery({
    queryKey: ['badges', buildId, sno],
    queryFn: () => entityBadges(buildId, sno),
  });
  if (!data || (data.badges.length === 0 && !data.speech)) return null;
  const s = data.speech;
  return (
    <div className={styles.row} aria-label="Badges">
      {data.badges.map((b) => (
        <Tooltip key={b.label} content={b.why} relationship="description">
          <Badge appearance="tint" color={COLOR[b.label] ?? (b.label.startsWith('Season') ? 'brand' : 'informative')}>
            {b.label}
          </Badge>
        </Tooltip>
      ))}
      {s && (
        <>
          <Caption1 className={styles.muted}>{s.group === 'wWiseSoundBank' ? 'Voice lines in' : 'Lines of'}</Caption1>
          <RefChip kind="sno" sno={s.sno} group={s.group} name={s.name} display={s.display} status={s.status} onOpen={onOpen} />
        </>
      )}
    </div>
  );
}
