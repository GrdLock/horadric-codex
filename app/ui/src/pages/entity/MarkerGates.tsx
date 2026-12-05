// What gates a marker: its conditions (gizmo, visibility, …), its lock, the set's own condition and the
// markers that link to it, so a hidden portal shows the gizmo that opens it.
import { Body1, Button, Caption1, makeStyles, Spinner, tokens, Tooltip } from '@fluentui/react-components';
import { DismissRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { markerGates, type LockInfo, type MarkerGates, type RefTarget } from '../../api';
import { ConditionChip } from './logic/ConditionTree';
import { LogicContext } from './logic/Sentence';
import { RefChip, type OpenAt } from './RefChip';

const useStyles = makeStyles({
  gates: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  linked: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px', minWidth: 0 },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '8px 12px',
    marginBottom: '8px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    boxShadow: `inset 3px 0 0 ${tokens.colorBrandStroke1}`,
    maxHeight: '40vh',
    overflow: 'auto',
    flexShrink: 0,
  },
  head: { display: 'flex', alignItems: 'center', gap: '8px' },
  title: { fontWeight: tokens.fontWeightSemibold },
  grow: { flex: '1 1 auto' },
});

export const GATE_ROLE: Record<string, string> = {
  enable: 'enabled by',
  visibility: 'visible when',
  gizmo: 'usable when',
};

type Open = (sno: number, at?: OpenAt) => void;

function lockText(lock: LockInfo): string {
  const n = lock.count > 0 ? lock.count : 1;
  // the lock asks for an item but the data leaves it unnamed (the server may decide), so there's nothing to link
  if (!lock.item)
    return `locked: needs ${n === 1 ? 'an item' : `${n} items`} the data doesn’t name${lock.consumed ? ' (used up)' : ''}`;
  return `locked: needs ${n} ×`;
}

function Lock({ lock, onOpen }: { lock: LockInfo; onOpen: Open }) {
  const styles = useStyles();
  return (
    <span className={styles.line}>
      <Caption1 className={styles.muted}>{lockText(lock)}</Caption1>
      {lock.item && <TargetChip target={lock.item} onOpen={onOpen} />}
      {lock.item && lock.consumed && <Caption1 className={styles.muted}>(used up)</Caption1>}
    </span>
  );
}

function TargetChip({ target, onOpen }: { target: RefTarget; onOpen: Open }) {
  return (
    <RefChip
      kind="sno"
      sno={target.sno}
      group={target.group}
      name={target.name}
      display={target.display}
      status={target.status}
      onOpen={onOpen}
    />
  );
}

/** One marker's gates. `setSno` lets linked markers open the set at themselves. Needs a LogicContext. */
export function MarkerGatesView({
  gates,
  setSno,
  setName = null,
  onOpen,
  showSet = true,
}: {
  gates: MarkerGates;
  setSno: number | null;
  setName?: string | null;
  onOpen: Open;
  /** Show the set's own condition and layer (off where the set is shown already). */
  showSet?: boolean;
}) {
  const styles = useStyles();
  const ownGates = gates.conditions.length > 0 || gates.lock;
  return (
    <div className={styles.gates}>
      {ownGates && (
        <div className={styles.line}>
          {gates.conditions.map(([role, t]) => (
            <ConditionChip key={`${role}-${t.sno}`} target={t} role={GATE_ROLE[role] ?? role} />
          ))}
          {gates.lock && <Lock lock={gates.lock} onOpen={onOpen} />}
        </div>
      )}
      {showSet && (gates.setCondition || gates.layer) && (
        <div className={styles.line}>
          {gates.layer && <Caption1 className={styles.muted}>layer {gates.layer}</Caption1>}
          {gates.setCondition && <ConditionChip target={gates.setCondition} role="layer enabled by" />}
        </div>
      )}
      {gates.linkedFrom.map((m) => (
        <div key={m.nid} className={styles.linked} style={{ paddingLeft: `${(m.depth - 1) * 16}px` }}>
          <Caption1 className={styles.muted}>{m.depth === 1 ? 'linked from' : 'which is linked from'}</Caption1>
          {setSno !== null ? (
            <RefChip
              kind="marker"
              sno={setSno}
              group="MarkerSet"
              name={setName}
              display={null}
              status="ok"
              value={m.nid}
              marker={m.actor}
              detail={`#${m.nid}`}
              onOpen={onOpen}
            />
          ) : (
            <Caption1>#{m.nid}</Caption1>
          )}
          {m.conditions.map(([role, t]) => (
            <ConditionChip key={`${role}-${t.sno}`} target={t} role={GATE_ROLE[role] ?? role} />
          ))}
          {m.lock && <Lock lock={m.lock} onOpen={onOpen} />}
          {m.conditions.length === 0 && !m.lock && <Caption1 className={styles.muted}>no conditions</Caption1>}
        </div>
      ))}
      {gates.linksTo.length > 0 && (
        <Caption1 className={styles.muted}>links to {gates.linksTo.map((n) => `#${n}`).join(', ')}</Caption1>
      )}
    </div>
  );
}

/** The panel above the Fields tree when a MarkerSet opens at one marker. */
export function MarkerPanel({
  buildId,
  sno,
  nid,
  onOpen,
  onClear,
}: {
  buildId: string;
  sno: number;
  nid: number;
  onOpen: Open;
  onClear: () => void;
}) {
  const styles = useStyles();
  const { data, isLoading, error } = useQuery({
    queryKey: ['markerGates', buildId, sno, nid],
    queryFn: () => markerGates(buildId, sno, nid),
  });
  if (!isLoading && !error && data === null) return null;
  return (
    <LogicContext.Provider value={{ buildId, onOpen, showFields: false }}>
      <section className={styles.panel} aria-label={`Marker #${nid}`}>
        <div className={styles.head}>
          <Caption1 className={styles.muted}>Marker</Caption1>
          <span className={styles.title}>#{nid}</span>
          <span className={styles.grow} />
          <Tooltip content="Close the marker" relationship="label">
            <Button size="small" appearance="subtle" icon={<DismissRegular />} onClick={onClear} />
          </Tooltip>
        </div>
        {isLoading && <Spinner size="extra-tiny" label="Reading the marker…" labelPosition="after" />}
        {error && <Body1>{String(error)}</Body1>}
        {data &&
          (data.conditions.length === 0 && !data.lock && data.linkedFrom.length === 0 && !data.setCondition ? (
            <Caption1 className={styles.muted}>
              No conditions, lock or linked markers{data.layer ? ` (layer ${data.layer})` : ''}.
            </Caption1>
          ) : (
            <MarkerGatesView gates={data} setSno={sno} onOpen={onOpen} />
          ))}
      </section>
    </LogicContext.Provider>
  );
}
