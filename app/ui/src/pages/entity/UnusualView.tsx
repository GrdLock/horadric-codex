// "Unusual": what sets this file apart. Fields few files of its group fill in, words almost no other text uses, and
// lists whose length differs from its closest siblings. Each finding is a card: a big number, a sentence and links.
import { Body1, Caption1, makeStyles, Spinner, tokens } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { entityUnusual, type UnusualCard } from '../../api';
import { formatCount } from '../../format';
import { RefLink } from '../detective/common';

const KIND_LABEL: Record<UnusualCard['kind'], string> = {
  rareField: 'Rare field',
  rareWord: 'Rare word',
  shape: 'Unlike its siblings',
};

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '14px', overflow: 'auto', flex: '1 1 auto', minHeight: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  cards: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '10px' },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '10px 12px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  big: { fontSize: tokens.fontSizeHero800, lineHeight: tokens.lineHeightHero800, fontWeight: tokens.fontWeightSemibold },
  links: { display: 'flex', flexWrap: 'wrap', gap: '4px 10px' },
});

function Card({ c, onOpen }: { c: UnusualCard; onOpen: (sno: number) => void }) {
  const styles = useStyles();
  return (
    <div className={styles.card}>
      <Caption1 className={styles.muted}>{KIND_LABEL[c.kind]}</Caption1>
      <div className={styles.big}>{c.big}</div>
      <Body1>{c.sentence}</Body1>
      {c.links.length > 0 && (
        <div className={styles.links}>
          {c.links.map((t, i) => (
            <RefLink key={`${t.sno}-${i}`} target={t} onOpen={onOpen} />
          ))}
          {c.more > 0 && <Caption1 className={styles.muted}>and {formatCount(c.more)} more</Caption1>}
        </div>
      )}
    </div>
  );
}

export function UnusualView({ buildId, sno, onOpen }: { buildId: string; sno: number; onOpen: (sno: number) => void }) {
  const styles = useStyles();
  const q = useQuery({ queryKey: ['entityUnusual', buildId, sno], queryFn: () => entityUnusual(buildId, sno) });
  const data = q.data;
  return (
    <div className={styles.wrap} data-help="entity-unusual">
      {q.isLoading && <Spinner size="small" label="Comparing with the rest of its group…" />}
      {q.error && <Caption1>{String(q.error)}</Caption1>}
      {data && data.cards.length === 0 && (
        <Body1 className={styles.muted}>
          Nothing stands out: no rare fields or words, and its lists are sized like its closest siblings'.
        </Body1>
      )}
      {data && data.cards.length > 0 && (
        <div className={styles.cards}>
          {data.cards.map((c) => (
            <Card key={`${c.kind}-${c.key}`} c={c} onOpen={onOpen} />
          ))}
        </div>
      )}
      {data && data.siblings.length > 0 && (
        <Caption1 className={styles.muted}>
          Closest siblings (same group and type, most fields in common):{' '}
          {data.siblings.map((t, i) => (
            <span key={t.sno ?? i}>
              {i > 0 && ', '}
              <RefLink target={t} onOpen={onOpen} />
            </span>
          ))}
        </Caption1>
      )}
    </div>
  );
}
