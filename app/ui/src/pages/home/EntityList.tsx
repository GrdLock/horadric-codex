import { Caption1, makeStyles, tokens } from '@fluentui/react-components';
import { groupColor } from '../../groups';
import type { EntityRef } from '../../recent';
import { hasRealName, nameOf } from '../../names';

const useStyles = makeStyles({
  list: { display: 'flex', flexDirection: 'column', gap: '2px' },
  item: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    minWidth: 0,
    padding: '5px 8px',
    border: 'none',
    borderRadius: tokens.borderRadiusMedium,
    background: 'none',
    color: tokens.colorNeutralForeground1,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  dot: { width: '9px', height: '9px', borderRadius: '50%', flexShrink: 0 },
  name: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  sub: { color: tokens.colorNeutralForeground3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
});

/** Recent or pinned files as a compact clickable list. */
export function EntityList({
  items,
  onPick,
  buildLabel,
}: {
  items: EntityRef[];
  onPick: (item: EntityRef) => void;
  /** Shows which build an item belongs to when the list mixes builds. */
  buildLabel?: (id: string) => string | undefined;
}) {
  const styles = useStyles();
  return (
    <div className={styles.list}>
      {items.map((item) => (
        <button
          key={`${item.build}:${item.sno}`}
          type="button"
          className={styles.item}
          title={`${item.group ?? '?'}/${item.name ?? '?'} · SNO ${item.sno}`}
          onClick={() => onPick(item)}
        >
          <span className={styles.dot} style={{ backgroundColor: groupColor(item.group) }} />
          <span className={styles.name}>{nameOf(item.display, item.name, item.sno)}</span>
          <Caption1 className={styles.sub}>
            {item.group ?? '?'}
            {hasRealName(item.display) && item.name ? ` · ${item.name}` : ''}
            {buildLabel?.(item.build) ? ` · ${buildLabel(item.build)}` : ''}
          </Caption1>
        </button>
      ))}
    </div>
  );
}
