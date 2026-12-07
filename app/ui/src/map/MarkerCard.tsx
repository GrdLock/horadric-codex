// The side-panel card of a global marker picked on the map: its number, actor, marker set, destination and
// the conditions that gate it, each with a button to its file.
import { Badge, Button, Caption1, makeStyles, Subtitle2, Switch, tokens } from '@fluentui/react-components';
import { DismissRegular, DocumentRegular, LocationRippleRegular, MapRegular } from '@fluentui/react-icons';
import type { OverviewMarker } from './api';
import { CONDITION_ROLE_TEXT } from './globals';

const useStyles = makeStyles({
  card: { display: 'flex', flexDirection: 'column', gap: '6px' },
  head: { display: 'flex', alignItems: 'center', gap: '8px' },
  grow: { flex: '1 1 auto' },
  row: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 },
  label: { color: tokens.colorNeutralForeground3, flex: '0 0 auto' },
  name: { fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-word', minWidth: 0, flex: '1 1 auto' },
  muted: { color: tokens.colorNeutralForeground3 },
  buttons: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
});

export interface MarkerCardProps {
  marker: OverviewMarker;
  onOpen: (sno: number) => void;
  onClose: () => void;
  /** Its zone set's toggle, when the area has it. */
  zone?: { on: boolean; set: (on: boolean) => void } | null;
  /** World mode: open the tiles around it. */
  onShowArea?: () => void;
  /** Every global marker on the same spot (it included), to switch between them. */
  stack?: OverviewMarker[];
  onPick?: (m: OverviewMarker) => void;
  /** What's near this?: everything placed around it. */
  onNear?: () => void;
}

function Row({ label, name, sno, onOpen }: { label: string; name: string | null | undefined; sno: number | null; onOpen: (sno: number) => void }) {
  const styles = useStyles();
  if (sno === null) return null;
  return (
    <div className={styles.row}>
      <Caption1 className={styles.label}>{label}</Caption1>
      <Caption1 className={styles.name}>{name ?? `SNO ${sno}`}</Caption1>
      <Button size="small" appearance="transparent" icon={<DocumentRegular />} aria-label={`Open ${name ?? sno}`} onClick={() => onOpen(sno)} />
    </div>
  );
}

export function MarkerCard({ marker: m, onOpen, onClose, zone, onShowArea, stack, onPick, onNear }: MarkerCardProps) {
  const styles = useStyles();
  const conditions = m.conditions ?? [];
  return (
    <section className={styles.card} aria-label="Selected global marker" data-tour="marker-card">
      <div className={styles.head}>
        <Subtitle2 as="h2" className={styles.grow}>
          Global marker #{m.index ?? '?'}
        </Subtitle2>
        <Badge size="small" appearance="tint" color={m.data === 'Portal' ? 'brand' : 'informative'}>
          {m.data ?? 'Marker'}
        </Badge>
        <Button size="small" appearance="transparent" icon={<DismissRegular />} aria-label="Close" onClick={onClose} />
      </div>
      {stack && stack.length > 1 && (
        <div className={styles.buttons} role="group" aria-label="Markers on this spot">
          <Caption1 className={styles.muted}>{stack.length} markers on this spot:</Caption1>
          {stack.map((o) => (
            <Button
              key={o.index}
              size="small"
              appearance={o.index === m.index ? 'primary' : 'subtle'}
              title={`${o.data ?? 'Marker'} · ${o.setName ?? ''}`}
              onClick={() => onPick?.(o)}
            >
              #{o.index}
            </Button>
          ))}
        </div>
      )}
      <Row label="Actor" name={m.name} sno={m.actor} onOpen={onOpen} />
      <Row label="Marker set" name={m.setName} sno={m.markerSet} onOpen={onOpen} />
      <Row label="Leads to" name={m.destName} sno={m.destWorld} onOpen={onOpen} />
      {conditions.map((c) => (
        <Row key={`${c.role}-${c.sno}`} label={CONDITION_ROLE_TEXT[c.role] ?? c.role} name={c.name} sno={c.sno} onOpen={onOpen} />
      ))}
      {conditions.length === 0 && <Caption1 className={styles.muted}>No condition: always there.</Caption1>}
      <Caption1 className={styles.muted}>
        x {m.p[0].toFixed(1)}, y {m.p[1].toFixed(1)}, z {m.p[2].toFixed(1)}
      </Caption1>
      {zone && (
        <Switch
          label={zone.on ? 'Its zone set is shown' : 'Show its zone set'}
          checked={zone.on}
          onChange={(_, d) => zone.set(d.checked)}
        />
      )}
      {(onShowArea || onNear) && (
        <div className={styles.buttons}>
          {onShowArea && (
            <Button size="small" icon={<MapRegular />} onClick={onShowArea}>
              Open the tiles around it
            </Button>
          )}
          {onNear && (
            <Button size="small" icon={<LocationRippleRegular />} onClick={onNear} data-tour="marker-near">
              What’s near this?
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
