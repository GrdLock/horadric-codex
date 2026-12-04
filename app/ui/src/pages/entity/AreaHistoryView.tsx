// Area history: what changed at one place, build by build (a marker set, a scene's layer sets, or a box of a world).
// "No change" reads as plainly as a change.
import { Fragment } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  Spinner,
  Subtitle2,
  tokens,
} from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { areaHistory, type AreaMarked, type AreaPlace, type AreaStep } from '../../api';
import { formatCount } from '../../format';
import { HelpButton } from '../../help/HelpButton';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  build: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    gap: '4px 12px',
    padding: '6px 10px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  step: { display: 'flex', flexDirection: 'column', gap: '4px', marginLeft: '18px', paddingLeft: '10px', borderLeft: `2px solid ${tokens.colorNeutralStroke2}` },
  set: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: tokens.fontSizeBase200 },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
});

const STATUS_BADGE: Record<AreaStep['status'], { text: string; color: 'success' | 'warning' | 'informative' | 'danger' | 'subtle' }> = {
  same: { text: 'No change', color: 'success' },
  changed: { text: 'Changed', color: 'warning' },
  appeared: { text: 'Appeared', color: 'informative' },
  gone: { text: 'Gone', color: 'danger' },
  absent: { text: 'Not there', color: 'subtle' },
};

const pos = (p: [number, number, number]) => `${p[0].toFixed(1)}, ${p[1].toFixed(1)}, ${p[2].toFixed(1)}`;

function MarkedList({ verb, list }: { verb: string; list: AreaMarked[] }) {
  const styles = useStyles();
  if (list.length === 0) return null;
  return (
    <>
      {list.map((m, k) => (
        <div key={k} className={styles.mono}>
          {verb} {m.name}
          {m.nids.length > 0 && ` #${m.nids.join(', #')}`} at {pos(m.at)}
        </div>
      ))}
    </>
  );
}

function Step({ step }: { step: AreaStep }) {
  const styles = useStyles();
  const b = STATUS_BADGE[step.status];
  return (
    <div className={styles.step}>
      <div>
        <Badge appearance="tint" color={b.color}>
          {b.text}
        </Badge>{' '}
        <Caption1>
          {step.from} → {step.to}: {step.summary}
        </Caption1>
      </div>
      {step.sets.map((s) => (
        <div key={s.set} className={styles.set}>
          <Caption1 className={styles.muted}>
            {s.set}
            {s.status === 'added' && ' (new set)'}
            {s.status === 'removed' && ' (set gone)'}
            {s.status === 'changed' && `: ${formatCount(s.markersBefore)} → ${formatCount(s.markersAfter)} markers`}
          </Caption1>
          <MarkedList verb="+" list={s.added} />
          <MarkedList verb="−" list={s.removed} />
          {s.moved > 0 && <Caption1>{formatCount(s.moved)} moved</Caption1>}
          {s.changed > 0 && <Caption1>{formatCount(s.changed)} with changed fields (see Compare → Marker changes)</Caption1>}
          {s.top.map((t, k) => (
            <div key={k} className={styles.mono}>
              {t.path}: {t.old || '(none)'} → {t.new || '(none)'}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function AreaHistoryView({ buildId, place }: { buildId: string; place: AreaPlace }) {
  const styles = useStyles();
  const q = useQuery({ queryKey: ['areaHistory', buildId, place], queryFn: () => areaHistory(buildId, place) });
  const data = q.data;
  return (
    <section className={styles.wrap} data-help="area-history" aria-label="Area history">
      <Subtitle2>Area history</Subtitle2>
      {q.isLoading && <Spinner size="small" label="Comparing the markers in every build…" />}
      {q.error && <Body1>{String(q.error)}</Body1>}
      {data && (
        <>
          <Caption1 className={styles.muted}>
            {data.title}. {formatCount(data.builds.length)} indexed builds, oldest first.
          </Caption1>
          {data.builds.length < 2 && (
            <Body1 className={styles.muted}>Index another build (an older patch, a PTR) to see what changed here.</Body1>
          )}
          {data.builds.map((b, i) => (
            <Fragment key={b.build}>
              {i > 0 && data.steps[i - 1] && <Step step={data.steps[i - 1]} />}
              <div className={styles.build}>
                <Body1>
                  <b>{b.label}</b>
                </Body1>
                {b.error ? (
                  <Caption1>{b.error}</Caption1>
                ) : !b.present ? (
                  <Caption1 className={styles.muted}>not in this build</Caption1>
                ) : (
                  <Caption1>
                    {formatCount(b.markers)} markers
                    {b.kinds.length > 0 && `: ${b.kinds.map(([k, n]) => `${n} ${k.replace(/^[A-Za-z]+:/, '')}`).join(', ')}`}
                  </Caption1>
                )}
              </div>
            </Fragment>
          ))}
        </>
      )}
    </section>
  );
}

/** The map's "History of this area": the same timeline for the area's box. */
export function AreaHistoryDialog({ buildId, place, onClose }: { buildId: string; place: AreaPlace; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: '900px', width: '90vw' }}>
        <DialogBody>
          <DialogTitle action={<HelpButton topic="map.history" size="small" />}>History of this area</DialogTitle>
          <DialogContent style={{ maxHeight: '70vh', overflow: 'auto' }}>
            <AreaHistoryView buildId={buildId} place={place} />
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              Close
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
