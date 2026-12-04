// A quest's flow: an overview of its phases and the links between them, then one card per phase with its
// journal text and what each callback set waits for.
import { useCallback, useId, useMemo, useState } from 'react';
import { Badge, Body1, Caption1, makeStyles, mergeClasses, Subtitle2, tokens } from '@fluentui/react-components';
import { ArrowRightRegular } from '@fluentui/react-icons';
import type { QuestCallback, QuestFlow, QuestPhase } from '../../../api';
import { Markup } from '../../../markup';
import { ConditionChip } from './ConditionTree';
import { LinkChip, LogicContext, Sentence, sentenceText, useLogic } from './Sentence';
import { layoutFlow, type FlowLayout } from './flowLayout';

const NODE_W = 176;
const NODE_H = 50;
const COL_GAP = 64;
const ROW_GAP = 18;
const PAD = 8;
const LOOP = 34;

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '16px' },
  facts: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px' },
  factGroup: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
  muted: { color: tokens.colorNeutralForeground3 },
  diagram: { overflowX: 'auto', paddingBottom: '4px' },
  node: { cursor: 'pointer' },
  cards: { display: 'flex', flexDirection: 'column', gap: '10px' },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '10px 14px',
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackground,
    scrollMarginTop: '8px',
  },
  flash: { borderLeftColor: tokens.colorBrandStroke1, borderRightColor: tokens.colorBrandStroke1, borderTopColor: tokens.colorBrandStroke1, borderBottomColor: tokens.colorBrandStroke1 },
  cardHead: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' },
  journal: { color: tokens.colorNeutralForeground2 },
  set: { display: 'flex', flexDirection: 'column', gap: '2px', paddingLeft: '4px' },
  setHead: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', color: tokens.colorNeutralForeground2 },
  callbacks: { listStyleType: 'disc', margin: '0', paddingLeft: '22px', display: 'flex', flexDirection: 'column', gap: '2px' },
  callback: { lineHeight: '24px' },
  line: { display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', columnGap: '4px', rowGap: '2px' },
  objective: { color: tokens.colorNeutralForeground2, fontStyle: 'italic' },
  phaseLink: {
    border: 'none',
    backgroundColor: 'transparent',
    padding: 0,
    color: tokens.colorBrandForeground1,
    fontFamily: 'inherit',
    fontSize: 'inherit',
    fontWeight: tokens.fontWeightSemibold,
    cursor: 'pointer',
    ':hover': { textDecorationLine: 'underline' },
  },
});

function phaseType(p: QuestPhase): string {
  return sentenceText([p.kind]).replace(/\?$/, '');
}

const KIND_COLOR: Record<number, 'brand' | 'informative' | 'warning' | 'subtle'> = {
  0: 'informative',
  1: 'brand',
  2: 'subtle',
  3: 'subtle',
  4: 'warning',
};

function PhaseLink({ uid }: { uid: number }) {
  const styles = useStyles();
  const { onPhase } = useLogic();
  return (
    <button type="button" className={styles.phaseLink} onClick={() => onPhase?.(uid)}>
      phase {uid}
    </button>
  );
}

function Diagram({ flow, layout, onPhase }: { flow: QuestFlow; layout: FlowLayout; onPhase: (uid: number) => void }) {
  const styles = useStyles();
  const markerId = useId().replace(/:/g, '');
  const byUid = new Map(flow.phases.map((p) => [p.uid, p]));
  const pos = new Map(
    layout.nodes.map((n) => [n.uid, { x: PAD + n.rank * (NODE_W + COL_GAP), y: PAD + n.row * (NODE_H + ROW_GAP) }]),
  );
  const hasBack = layout.edges.some((e) => e.back);
  const width = PAD * 2 + layout.ranks * NODE_W + Math.max(0, layout.ranks - 1) * COL_GAP;
  const height = PAD * 2 + layout.rows * NODE_H + Math.max(0, layout.rows - 1) * ROW_GAP + (hasBack ? LOOP + 6 : 0);
  return (
    <div className={styles.diagram} data-help="entity-quest-diagram">
      <svg width={width} height={height} role="img" aria-label="Phases and the links between them">
        <defs>
          <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: tokens.colorNeutralForeground3 }} />
          </marker>
        </defs>
        {layout.edges.map((e, i) => {
          const a = pos.get(e.from);
          const b = pos.get(e.to);
          if (!a || !b) return null;
          let d: string;
          if (e.from === e.to) {
            const x = a.x + NODE_W - 24;
            const y = a.y + NODE_H;
            d = `M ${x} ${y} C ${x + 30} ${y + LOOP}, ${x - 40} ${y + LOOP}, ${x - 16} ${y}`;
          } else if (e.back) {
            const x1 = a.x + NODE_W / 2;
            const x2 = b.x + NODE_W / 2 + 10;
            const bottom = Math.max(a.y, b.y) + NODE_H + LOOP;
            d = `M ${x1} ${a.y + NODE_H} C ${x1} ${bottom}, ${x2} ${bottom}, ${x2} ${b.y + NODE_H}`;
          } else {
            const x1 = a.x + NODE_W;
            const y1 = a.y + NODE_H / 2;
            const x2 = b.x;
            const y2 = b.y + NODE_H / 2;
            const dx = COL_GAP / 2;
            d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
          }
          return (
            <path
              key={i}
              d={d}
              markerEnd={`url(#${markerId})`}
              style={{ fill: 'none', stroke: tokens.colorNeutralForeground3, strokeWidth: 1.4, strokeDasharray: e.back ? '4 3' : undefined }}
            />
          );
        })}
        {layout.nodes.map((n) => {
          const p = byUid.get(n.uid);
          const at = pos.get(n.uid);
          if (!p || !at) return null;
          const start = p.kindValue === 1;
          return (
            <g
              key={n.uid}
              className={styles.node}
              transform={`translate(${at.x} ${at.y})`}
              onClick={() => onPhase(n.uid)}
              role="button"
              tabIndex={0}
              aria-label={`Phase ${n.uid}, ${phaseType(p)}`}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  onPhase(n.uid);
                }
              }}
            >
              <title>{p.text ?? `Phase ${n.uid}`}</title>
              <rect
                width={NODE_W}
                height={NODE_H}
                rx={6}
                style={{
                  fill: tokens.colorNeutralBackground1,
                  stroke: start ? tokens.colorBrandStroke1 : tokens.colorNeutralStroke1,
                  strokeWidth: start ? 2 : 1,
                }}
              />
              <text x={10} y={20} style={{ fill: tokens.colorNeutralForeground1, fontSize: 13, fontWeight: 600 }}>
                Phase {n.uid}
              </text>
              <text x={10} y={38} style={{ fill: tokens.colorNeutralForeground3, fontSize: 12 }}>
                {phaseType(p).slice(0, 24)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function CallbackLine({ cb }: { cb: QuestCallback }) {
  const styles = useStyles();
  return (
    <li className={styles.callback}>
      <span className={styles.line}>
        <Sentence parts={[cb.event]} />
        {cb.needed > 1 && <Badge size="small" appearance="tint">×{cb.needed}</Badge>}
        {cb.filters.map((f, i) => (
          <span key={i} className={styles.line}>
            <span className={styles.muted}>·</span>
            <Sentence parts={f} />
          </span>
        ))}
        {cb.world && (
          <span className={styles.line}>
            <span className={styles.muted}>· in</span>
            <LinkChip link={cb.world} />
          </span>
        )}
        {cb.condition && (
          <span className={styles.line}>
            <span className={styles.muted}>· if</span>
            <ConditionChip link={cb.condition} />
          </span>
        )}
        {cb.objective && (
          <span className={styles.objective}>
            — “<Markup text={cb.objective} />”
          </span>
        )}
      </span>
    </li>
  );
}

function PhaseCard({ phase, flash }: { phase: QuestPhase; flash: boolean }) {
  const styles = useStyles();
  return (
    <section id={`phase-${phase.uid}`} className={mergeClasses(styles.card, flash && styles.flash)} aria-label={`Phase ${phase.uid}`}>
      <div className={styles.cardHead}>
        <Subtitle2>Phase {phase.uid}</Subtitle2>
        <Badge appearance="tint" color={KIND_COLOR[phase.kindValue] ?? 'subtle'}>
          <Sentence parts={[phase.kind]} />
        </Badge>
        {phase.linkedFrom.length > 0 && (
          <Caption1 className={styles.muted}>
            from{' '}
            {phase.linkedFrom.map((u, i) => (
              <span key={u}>
                {i > 0 && ', '}
                <PhaseLink uid={u} />
              </span>
            ))}
          </Caption1>
        )}
      </div>
      {phase.text && (
        <Body1 className={styles.journal}>
          <Markup text={phase.text} />
        </Body1>
      )}
      {phase.sets.length === 0 && <Caption1 className={styles.muted}>No callbacks.</Caption1>}
      {phase.sets.map((s) => (
        <div key={s.uid} className={styles.set}>
          <div className={styles.setHead}>
            <Caption1>Set {s.uid} waits for</Caption1>
            <ArrowRightRegular />
            {s.goesTo.length > 0 ? (
              <Caption1>
                then{' '}
                {s.goesTo.map((u, i) => (
                  <span key={u}>
                    {i > 0 && ' / '}
                    <PhaseLink uid={u} />
                  </span>
                ))}
              </Caption1>
            ) : (
              <Caption1 className={styles.muted}>no link (moving on is left to the server script)</Caption1>
            )}
          </div>
          <ul className={styles.callbacks}>
            {s.callbacks.map((cb) => (
              <CallbackLine key={cb.uid} cb={cb} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

export function QuestFlowView({ flow }: { flow: QuestFlow }) {
  const styles = useStyles();
  const ctx = useLogic();
  const layout = useMemo(() => layoutFlow(flow.phases), [flow.phases]);
  const [flash, setFlash] = useState<number | null>(null);
  const onPhase = useCallback((uid: number) => {
    document.getElementById(`phase-${uid}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    setFlash(uid);
    window.setTimeout(() => setFlash((f) => (f === uid ? null : f)), 1600);
  }, []);
  const byUid = new Map(flow.phases.map((p) => [p.uid, p]));
  const ordered = [...layout.nodes]
    .sort((a, b) => a.rank - b.rank || a.row - b.row)
    .map((n) => byUid.get(n.uid))
    .concat(layout.unlinked.map((u) => byUid.get(u)))
    .filter((p): p is QuestPhase => Boolean(p));

  return (
    <LogicContext.Provider value={{ ...ctx, onPhase }}>
      <div className={styles.wrap}>
        {(flow.startCondition || flow.requiredQuests.length > 0) && (
          <div className={styles.facts}>
            {flow.startCondition && (
              <span className={styles.factGroup}>
                <Caption1 className={styles.muted}>Starts when</Caption1>
                <ConditionChip link={flow.startCondition} />
              </span>
            )}
            {flow.requiredQuests.length > 0 && (
              <span className={styles.factGroup}>
                <Caption1 className={styles.muted}>Needs completed</Caption1>
                {flow.requiredQuests.map((q, i) => (
                  <LinkChip key={i} link={q} />
                ))}
              </span>
            )}
          </div>
        )}
        {flow.phases.length === 0 ? (
          <Body1 className={styles.muted}>This quest has no phases.</Body1>
        ) : (
          <>
            {layout.nodes.length > 0 && <Diagram flow={flow} layout={layout} onPhase={onPhase} />}
            {layout.unlinked.length > 0 && (
              <Caption1 className={styles.muted}>
                Not linked to other phases:{' '}
                {layout.unlinked.map((u, i) => {
                  const p = byUid.get(u);
                  return (
                    <span key={u}>
                      {i > 0 && ', '}
                      <PhaseLink uid={u} />
                      {p ? ` (${phaseType(p)})` : ''}
                    </span>
                  );
                })}
              </Caption1>
            )}
            <div className={styles.cards}>
              {ordered.map((p) => (
                <PhaseCard key={p.uid} phase={p} flash={flash === p.uid} />
              ))}
            </div>
          </>
        )}
      </div>
    </LogicContext.Provider>
  );
}
