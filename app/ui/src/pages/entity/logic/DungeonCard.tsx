// The dungeon type of a world in "How do I get in?": its DungeonArchetypes row inline, the key / sigil lists
// (KeyedDungeonTypes arDungeons) that include it with the conditions reading them, and badges that each say
// what they were read from.
import { Badge, Caption1, makeStyles, Subtitle2, tokens, Tooltip } from '@fluentui/react-components';
import type { DungeonType, FileBrief } from '../../../api';
import { formatCount } from '../../../format';
import { RefChip } from '../RefChip';
import { RowFields } from '../RowPanel';
import { ConditionChip } from './ConditionTree';
import { LinkChip, TargetChip, useLogic } from './Sentence';

const useStyles = makeStyles({
  head: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '10px', marginBottom: '6px' },
  card: {
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: '14px',
    rowGap: '4px',
    padding: '10px 14px',
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackground,
  },
  label: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, lineHeight: '24px' },
  cell: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  row: { gridColumn: '2', paddingBottom: '4px' },
  list: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 },
  key: { display: 'flex', flexDirection: 'column', gap: '2px' },
  badges: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
});

function FileChip({ file }: { file: FileBrief }) {
  const { onOpen } = useLogic();
  return (
    <RefChip
      kind="sno"
      sno={file.sno}
      group={file.group}
      name={file.name}
      display={file.display}
      status="ok"
      onOpen={onOpen}
    />
  );
}

export function DungeonCard({ dungeon }: { dungeon: DungeonType }) {
  const styles = useStyles();
  const { buildId, onOpen } = useLogic();
  const a = dungeon.archetype;
  return (
    <section aria-label="Dungeon type" data-tour="dungeon-card">
      <div className={styles.head}>
        <Subtitle2>Dungeon type</Subtitle2>
        {dungeon.badges.length > 0 && (
          <span className={styles.badges}>
            {dungeon.badges.map((b) => (
              <Tooltip key={b.label} content={b.why} relationship="description">
                <Badge appearance="tint" color={b.label === 'Torment-gated' ? 'danger' : 'brand'}>
                  {b.label}
                </Badge>
              </Tooltip>
            ))}
          </span>
        )}
      </div>
      <div className={styles.card}>
        <span className={styles.label}>Archetype</span>
        <span className={styles.cell}>
          {a ? <LinkChip link={a} /> : <Caption1 className={styles.muted}>none (no gbidDungeonArchetype)</Caption1>}
          {dungeon.seasonal !== null && (
            <Caption1 className={styles.muted}>bIsSeasonal {dungeon.seasonal ? '1 (seasonal)' : '0'}</Caption1>
          )}
        </span>
        {a?.sno != null && dungeon.rowPointer && (
          <span className={styles.row}>
            <RowFields buildId={buildId} sno={a.sno} pointer={dungeon.rowPointer} onOpen={onOpen} />
          </span>
        )}
        {dungeon.mapIconCondition && (
          <>
            <span className={styles.label}>Map icon</span>
            <span className={styles.cell}>
              <ConditionChip target={dungeon.mapIconCondition} role="shown when" />
            </span>
          </>
        )}
        {dungeon.enabledBy.length > 0 && (
          <>
            <span className={styles.label}>Portals enabled by</span>
            <span className={styles.cell}>
              {dungeon.enabledBy.map((t) => (
                <ConditionChip key={t.sno} target={t} role="enabled by" />
              ))}
            </span>
          </>
        )}
        <span className={styles.label}>Key / sigil lists</span>
        <span className={styles.list} data-tour="dungeon-keys">
          {dungeon.keyLists.length === 0 ? (
            <Caption1 className={styles.muted}>
              No key or sigil list (KeyedDungeonTypes arDungeons) includes this world.
            </Caption1>
          ) : (
            dungeon.keyLists.map((k) => (
              <span key={`${k.table.id}-${k.row}`} className={styles.key}>
                <span className={styles.cell}>
                  <RefChip
                    kind="gbid"
                    sno={k.table.sno}
                    group={k.table.group}
                    name={k.row}
                    display={null}
                    status="ok"
                    detail={`${k.table.group}/${k.table.name}`}
                    onOpen={onOpen}
                    at={{ row: k.row }}
                  />
                  <Caption1 className={styles.muted}>
                    {formatCount(k.dungeons)} dungeon{k.dungeons === 1 ? '' : 's'}
                  </Caption1>
                  {k.sigil && (
                    <>
                      <Caption1 className={styles.muted}>key item</Caption1>
                      <TargetChip target={k.sigil} />
                    </>
                  )}
                </span>
                {k.conditions.length > 0 && (
                  <span className={styles.cell}>
                    <Caption1 className={styles.muted}>read by</Caption1>
                    {k.conditions.map((c) => (
                      <FileChip key={c.id} file={c} />
                    ))}
                  </span>
                )}
              </span>
            ))
          )}
        </span>
      </div>
    </section>
  );
}
