// A row of group chips with counts that filters a list to one group (click again to clear).
import { useState } from 'react';
import { makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import type { GroupCount } from '../api';
import { formatCount } from '../format';
import { groupColor } from '../groups';

/** Chips shown before "more groups". */
const CHIPS = 8;

const useStyles = makeStyles({
  chips: { display: 'flex', flexWrap: 'wrap', gap: '4px' },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: '2px 8px',
    border: 'none',
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    color: tokens.colorNeutralForeground1,
    font: 'inherit',
    fontSize: tokens.fontSizeBase200,
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundPressed },
  },
  on: { outline: `2px solid ${tokens.colorBrandStroke1}`, outlineOffset: '-2px' },
  dot: { width: '8px', height: '8px', borderRadius: '50%', flexShrink: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
});

export function GroupChips({
  groups,
  selected,
  onSelect,
  label = 'Groups',
}: {
  groups: GroupCount[];
  selected: string | undefined;
  onSelect: (group: string | undefined) => void;
  label?: string;
}) {
  const styles = useStyles();
  const [all, setAll] = useState(false);
  if (groups.length < 2 && !selected) return null;
  // keep the selected group visible even past the cut
  const shown = all ? groups : groups.filter((g, i) => i < CHIPS || g.group === selected);
  return (
    <div className={styles.chips} role="group" aria-label={label}>
      {shown.map((g) => (
        <button
          key={g.group}
          type="button"
          className={mergeClasses(styles.chip, selected === g.group && styles.on)}
          aria-pressed={selected === g.group}
          onClick={() => onSelect(selected === g.group ? undefined : g.group)}
        >
          <span className={styles.dot} style={{ backgroundColor: groupColor(g.group) }} />
          {g.group}
          <span className={styles.muted}>{formatCount(g.files)}</span>
        </button>
      ))}
      {groups.length > CHIPS && (
        <button type="button" className={styles.chip} onClick={() => setAll(!all)}>
          {all ? 'Fewer groups' : `${formatCount(groups.length - CHIPS)} more groups`}
        </button>
      )}
    </div>
  );
}
