// "What's near this?": everything placed within a radius of a spot, on every layer and zone set (off ones too),
// with a small top-down plot; for a placed object, which way it faces and what lies along that line.
import { useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  makeStyles,
  Spinner,
  SpinButton,
  Subtitle2,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { LocationRippleRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { mapNearSpot, type NearItem, type NearQuery, type NearSpot } from '../api';
import { useBuildLabel } from '../builds';
import { formatCount } from '../format';
import { AddToNotebook } from '../notebooks/AddToNotebook';
import { HelpButton } from '../help/HelpButton';
import { RefLink } from '../pages/detective/common';
import { plainText } from '../markup';

const useStyles = makeStyles({
  body: { display: 'flex', gap: '16px', alignItems: 'flex-start', minHeight: 0 },
  side: { display: 'flex', flexDirection: 'column', gap: '8px', flex: '0 0 240px' },
  list: { flex: '1 1 auto', minWidth: 0, maxHeight: '60vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '10px' },
  table: { borderCollapse: 'collapse', width: '100%', fontSize: tokens.fontSizeBase200 },
  th: { textAlign: 'left', color: tokens.colorNeutralForeground3, fontWeight: tokens.fontWeightRegular, padding: '2px 6px' },
  td: { padding: '2px 6px', verticalAlign: 'top', borderTop: `1px solid ${tokens.colorNeutralStroke3}` },
  num: { textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
  muted: { color: tokens.colorNeutralForeground3 },
  plot: { backgroundColor: tokens.colorSubtleBackgroundHover, borderRadius: tokens.borderRadiusMedium },
});

const m = (v: number) => `${v.toFixed(1)} m`;

/** "2.8 m below", "level", "1.2 m above". */
export function heightText(dz: number): string {
  if (Math.abs(dz) < 0.25) return 'level';
  return `${Math.abs(dz).toFixed(1)} m ${dz < 0 ? 'below' : 'above'}`;
}

function nameOf(t: NearItem['target']): string {
  return t.display ? plainText(t.display) : (t.name ?? `SNO ${t.sno}`);
}

/** The result as a Markdown table, for a notebook. */
export function nearMarkdown(r: NearSpot): string {
  const where = r.origin
    ? `${nameOf(r.origin.target)} (marker #${r.origin.nid} in ${r.origin.markerSet.name ?? '?'})`
    : `x ${r.at[0].toFixed(1)}, y ${r.at[1].toFixed(1)}, z ${r.at[2].toFixed(1)}`;
  const lines = [
    `Within ${r.radius} m of ${where}, ${r.areaTitle}:`,
    '',
    '| What | Distance | Height | Layer |',
    '|---|---|---|---|',
    ...r.items.map(
      (i) =>
        `| ${i.target.group ?? ''}/${i.target.name ?? i.target.sno} | ${m(i.distance)} | ${heightText(i.dz)} | ${i.layer}${i.layerOn ? '' : ' (off)'} |`,
    ),
  ];
  if (r.origin && r.along.length > 0) {
    lines.push('', `Along its facing line (${r.origin.facing.toFixed(1)}°):`, '');
    for (const a of r.along) lines.push(`- ${a.ahead ? 'ahead' : 'behind'}, ${a.off.toFixed(1)}° off, ${m(a.item.distance)}: ${a.item.target.name}`);
  }
  return lines.join('\n');
}

/** Top-down: the spot in the middle, +x right, +y up; the radius as a ring and the facing as a line. */
function Plot({ r }: { r: NearSpot }) {
  const styles = useStyles();
  const size = 240;
  const half = size / 2;
  const s = (half - 10) / r.radius;
  const xy = (p: [number, number, number]): [number, number] => [half + (p[0] - r.at[0]) * s, half - (p[1] - r.at[1]) * s];
  const f = r.origin ? (r.origin.facing * Math.PI) / 180 : null;
  return (
    <svg width={size} height={size} className={styles.plot} role="img" aria-label="Top-down plot">
      <circle cx={half} cy={half} r={half - 10} fill="none" stroke={tokens.colorNeutralStroke1} strokeDasharray="3 3" />
      {f !== null && (
        <>
          <line
            x1={half - Math.cos(f) * half}
            y1={half + Math.sin(f) * half}
            x2={half + Math.cos(f) * half}
            y2={half - Math.sin(f) * half}
            stroke={tokens.colorNeutralStroke1}
          />
          <line x1={half} y1={half} x2={half + Math.cos(f) * 30} y2={half - Math.sin(f) * 30} stroke={tokens.colorBrandForeground1} strokeWidth={2} />
        </>
      )}
      {r.items.map((i, k) => {
        const [x, y] = xy(i.p);
        return (
          <circle key={k} cx={x} cy={y} r={3.5} fill={i.layerOn ? tokens.colorPaletteGreenForeground1 : tokens.colorNeutralForeground3}>
            <title>{`${i.target.name} — ${m(i.distance)}, ${heightText(i.dz)}`}</title>
          </circle>
        );
      })}
      <circle cx={half} cy={half} r={5} fill={tokens.colorBrandForeground1} />
    </svg>
  );
}

function Gates({ item, onOpen }: { item: NearItem; onOpen: (sno: number) => void }) {
  if (item.gates.length === 0) return null;
  return (
    <>
      {item.gates.map(([role, t], k) => (
        <div key={k}>
          <Caption1>{role === 'layer' ? 'layer on when' : `${role} when`} </Caption1>
          <RefLink target={t} onOpen={onOpen} />
        </div>
      ))}
    </>
  );
}

export function NearSpotDialog({
  buildId,
  query,
  title,
  onClose,
  onOpen,
}: {
  buildId: string;
  query: NearQuery;
  /** What was clicked, for the title. */
  title: string;
  onClose: () => void;
  onOpen: (sno: number) => void;
}) {
  const styles = useStyles();
  const buildLabel = useBuildLabel(buildId);
  const [radius, setRadius] = useState(query.radius ?? 15);
  const q = useQuery({
    queryKey: ['nearSpot', buildId, query, radius],
    queryFn: () => mapNearSpot(buildId, { ...query, radius }),
  });
  const r = q.data;
  const open = (sno: number) => {
    onClose();
    onOpen(sno);
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: '1000px', width: '92vw' }}>
        <DialogBody>
          <DialogTitle action={<HelpButton topic="map.near" size="small" />}>Near {title}</DialogTitle>
          <DialogContent>
            <div className={styles.body} data-help="near-spot">
              <div className={styles.side}>
                <Field label="Radius (m)">
                  <SpinButton min={1} max={60} value={radius} onChange={(_, d) => d.value != null && setRadius(d.value)} />
                </Field>
                {r && <Plot r={r} />}
                {r && (
                  <Caption1 className={styles.muted}>
                    {r.areaTitle}. Green: on a layer the map shows; grey: on one it starts with off.
                    {r.origin && ` Facing ${r.origin.facing.toFixed(1)}° from +x (local +x taken as forward).`}
                  </Caption1>
                )}
              </div>
              <div className={styles.list}>
                {q.isLoading && <Spinner size="small" label="Reading the marker sets around it…" />}
                {q.error && <Body1>{String(q.error)}</Body1>}
                {r && r.items.length === 0 && <Body1 className={styles.muted}>Nothing else is placed within {radius} m.</Body1>}
                {r && r.items.length > 0 && (
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th className={styles.th}>What</th>
                        <th className={styles.th}>Distance</th>
                        <th className={styles.th}>Height</th>
                        <th className={styles.th}>Layer</th>
                        <th className={styles.th}>Gates</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.items.map((i, k) => (
                        <tr key={k}>
                          <td className={styles.td}>
                            <RefLink target={i.target} onOpen={open} showGroup={i.target.group !== 'Actor'} />
                            {i.chain.includes(' › ') && <div className={styles.muted}>{i.chain}</div>}
                          </td>
                          <td className={`${styles.td} ${styles.num}`}>{m(i.distance)}</td>
                          <td className={`${styles.td} ${styles.num}`}>{heightText(i.dz)}</td>
                          <td className={styles.td}>
                            {i.layer}
                            {!i.layerOn && <span className={styles.muted}> (off)</span>}
                          </td>
                          <td className={styles.td}>
                            <Gates item={i} onOpen={open} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {r && r.more > 0 && <Caption1 className={styles.muted}>and {formatCount(r.more)} more; make the radius smaller.</Caption1>}
                {r?.origin && (
                  <div data-help="near-spot-along">
                    <Subtitle2>Along its facing line</Subtitle2>
                    {r.along.length === 0 ? (
                      <Body1 className={styles.muted}>Nothing placed lies within 6° of the line, up to 120 m either way.</Body1>
                    ) : (
                      r.along.map((a, k) => (
                        <div key={k}>
                          <Caption1 className={styles.muted}>
                            {a.ahead ? 'ahead' : 'behind'}, {a.off.toFixed(1)}° off, {m(a.item.distance)}:{' '}
                          </Caption1>
                          <RefLink target={a.item.target} onOpen={open} />
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          </DialogContent>
          <DialogActions>
            {r && (
              <AddToNotebook
                newTitle={`Near ${title}`}
                make={async () => [{ type: 'text' as const, text: nearMarkdown(r), source: { build: buildId, buildLabel } }]}
              />
            )}
            <Button appearance="primary" onClick={onClose}>
              Close
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** The small button that opens it. */
export function NearButton({ onClick }: { onClick: () => void }) {
  return (
    <Tooltip content="What's near this?" relationship="label">
      <Button size="small" appearance="transparent" icon={<LocationRippleRegular />} onClick={onClick} data-help="near-spot-button" />
    </Tooltip>
  );
}
