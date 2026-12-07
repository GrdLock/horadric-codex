// "Versions": markers on one spot that the game picks between by condition (a journal that reads differently per
// choice). Each spot is a row of cards, side by side: the rule that picks it, its condition chips and the full text.
import { Body1, Caption1, makeStyles, Spinner, Subtitle2, tokens } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { entityVersions, type VersionInfo } from '../../api';
import { formatCount } from '../../format';
import { Markup, plainText } from '../../markup';
import { ConditionChip } from './logic/ConditionTree';
import { LogicContext } from './logic/Sentence';
import { RefLink } from '../detective/common';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '20px', overflow: 'auto', flex: '1 1 auto', minHeight: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  head: { display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap', marginBottom: '6px' },
  cards: { display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '6px' },
  card: {
    flex: '0 0 300px',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '10px 12px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  rule: { fontWeight: tokens.fontWeightSemibold },
  chips: { display: 'flex', flexDirection: 'column', gap: '2px' },
  text: { whiteSpace: 'pre-wrap', fontSize: tokens.fontSizeBase300, lineHeight: tokens.lineHeightBase300 },
  label: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

function Card({ v, onOpen }: { v: VersionInfo; onOpen: (sno: number) => void }) {
  const styles = useStyles();
  // one chip per condition (visibility and gizmo often name the same one)
  const seen = new Set<number | null>();
  const gates = v.gates.filter((g) => !seen.has(g.condition.sno) && seen.add(g.condition.sno));
  return (
    <div className={styles.card}>
      <Caption1 className={styles.muted}>
        marker #{v.nid} {v.actor && <RefLink target={v.actor} onOpen={onOpen} />}
      </Caption1>
      <Body1 className={styles.rule}>{v.rule}</Body1>
      {gates.length > 0 && (
        <div className={styles.chips}>
          {gates.map((g) => (
            <ConditionChip key={`${g.role}-${g.condition.sno}`} target={g.condition} role={v.gates.filter((x) => x.condition.sno === g.condition.sno).map((x) => x.role).join(', ')} />
          ))}
        </div>
      )}
      {v.text.length === 0 ? (
        <Caption1 className={styles.muted}>No text of its own.</Caption1>
      ) : (
        v.text
          .filter((l) => l.label !== 'Name')
          .map((l) => (
            <div key={l.label}>
              <div className={styles.label}>{l.label}</div>
              <div className={styles.text}>
                <Markup text={l.text} />
              </div>
            </div>
          ))
      )}
    </div>
  );
}

export function VersionsView({ buildId, sno, onOpen }: { buildId: string; sno: number; onOpen: (sno: number) => void }) {
  const styles = useStyles();
  const q = useQuery({ queryKey: ['entityVersions', buildId, sno], queryFn: () => entityVersions(buildId, sno) });
  const data = q.data;
  return (
    <LogicContext.Provider value={{ buildId, onOpen, showFields: false }}>
      <div className={styles.wrap} data-help="entity-versions" data-tour="versions">
        {q.isLoading && <Spinner size="small" label="Reading marker sets…" />}
        {q.error && <Caption1>{String(q.error)}</Caption1>}
        {data && data.groups.length === 0 && (
          <Body1 className={styles.muted}>
            No versions: no two markers stand on the same spot with different conditions
            {data.setsRead > 1 ? ` in the ${formatCount(data.setsRead)} marker sets that place it` : ''}.
          </Body1>
        )}
        {data?.groups.map((g, i) => (
          <section key={`${g.markerSet.sno}-${i}`}>
            <div className={styles.head}>
              <Subtitle2>
                {g.title ? plainText(g.title) : 'Versions'} ({g.versions.length})
              </Subtitle2>
              <Caption1 className={styles.muted}>
                in <RefLink target={g.markerSet} onOpen={onOpen} /> at {g.pos.map((p) => p.toFixed(1)).join(', ')}
              </Caption1>
            </div>
            <div className={styles.cards}>
              {g.versions.map((v) => (
                <Card key={v.nid} v={v} onOpen={onOpen} />
              ))}
            </div>
          </section>
        ))}
        {data && data.setsSkipped > 0 && (
          <Caption1 className={styles.muted}>{formatCount(data.setsSkipped)} marker sets were too large or past the limit and weren't read.</Caption1>
        )}
      </div>
    </LogicContext.Provider>
  );
}
