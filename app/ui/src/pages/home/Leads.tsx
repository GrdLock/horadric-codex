// Home's "Leads to follow": a few counts worked out live from the picked build's index, each opening the Detective
// tool that lists them. Nothing here is stored or shipped; the numbers come from the user's own index. The queries run
// one after another in the background (marked `background`, so the splash doesn't wait for them) and are kept for the
// session, so coming back to Home doesn't repeat them.
import { Body1, Button, Caption1, Card, makeStyles, Spinner, Subtitle2, Text, tokens, Tooltip } from '@fluentui/react-components';
import { DismissRegular } from '@fluentui/react-icons';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  detectiveDangling,
  detectiveDormant,
  detectiveOrphans,
  detectiveServerText,
  detectiveVariables,
  type BuildRow,
} from '../../api';
import { formatCount } from '../../format';
import { setHomeHidden } from './StartHere';

export interface Lead {
  id: string;
  title: string;
  /** One line on what the count means. */
  about: string;
  count: (build: string) => Promise<number>;
  /** The Detective search that lists them. */
  open: { tool: string; status?: string; verdict?: string };
}

// Quick ones first; Dormant reads every marker set, so it goes last.
export const LEADS: Lead[] = [
  {
    id: 'servertext',
    title: 'Text nothing sends',
    about: 'Lines of text no file in the export uses: said by the server, or not in the game yet.',
    count: async (b) => (await detectiveServerText(b, { noSender: true, templates: false }, 0, 1)).total,
    open: { tool: 'servertext', status: 'nosender' },
  },
  {
    id: 'encrypted',
    title: 'Links into encrypted files',
    about: 'Files that point at content still locked in this build, often things a later patch reveals.',
    count: async (b) =>
      (await detectiveDangling(b, undefined, undefined, undefined, 0, 1)).statuses.find((s) => s.status === 'encrypted')
        ?.targets ?? 0,
    open: { tool: 'dangling', status: 'encrypted' },
  },
  {
    id: 'orphans',
    title: 'Files nothing uses',
    about: 'Nothing else in the export links to them: cut content, leftovers, or things only the server loads.',
    count: async (b) => (await detectiveOrphans(b, undefined, false, 0, 1)).total,
    open: { tool: 'orphans' },
  },
  {
    id: 'variables',
    title: 'Variables nothing reads',
    about: 'Notes the game can keep on a character that no condition or quest in the export checks.',
    count: async (b) => (await detectiveVariables(b, undefined)).rows.filter((r) => r.flags.some((f) => f.kind === 'unread')).length,
    open: { tool: 'variables', status: 'unread' },
  },
  {
    id: 'blocked',
    title: 'Placed but can’t be met yet',
    about: 'Things placed in the world behind a test the client data rules out for now.',
    count: async (b) => (await detectiveDormant(b, { limit: 1 })).counts.blocked ?? 0,
    open: { tool: 'dormant', verdict: 'blocked' },
  },
];

const useStyles = makeStyles({
  section: { marginTop: '24px', maxWidth: '1200px' },
  head: { display: 'flex', alignItems: 'baseline', gap: '12px', marginBottom: '8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  spacer: { flex: '1 1 auto' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '12px' },
  card: { padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '4px' },
  count: { fontSize: tokens.fontSizeHero700, lineHeight: tokens.lineHeightHero700, fontWeight: tokens.fontWeightSemibold },
  about: { color: tokens.colorNeutralForeground2, flex: '1 1 auto' },
  pending: { minHeight: tokens.lineHeightHero700, display: 'flex', alignItems: 'center' },
});

export function Leads({ build }: { build: BuildRow }) {
  const styles = useStyles();
  const navigate = useNavigate();
  const client = useQueryClient();
  const key = (lead: Lead) => ['lead', lead.id, build.id, build.indexedAt];
  const done = (lead: Lead) => {
    const status = client.getQueryState(key(lead))?.status;
    return status === 'success' || status === 'error';
  };
  // a lead starts once the ones before it have finished (or failed), so they don't all compete for the disk at once
  const results = useQueries({
    queries: LEADS.map((lead, i) => ({
      queryKey: key(lead),
      queryFn: () => lead.count(build.id),
      staleTime: Infinity,
      gcTime: Infinity,
      retry: false,
      meta: { background: true },
      enabled: LEADS.slice(0, i).every(done),
    })),
  });
  return (
    <section className={styles.section} aria-label="Leads to follow" data-tour="leads">
      <div className={styles.head}>
        <Subtitle2 as="h2">Leads to follow</Subtitle2>
        <Caption1 className={styles.muted}>Counted from your index of {build.label}.</Caption1>
        <div className={styles.spacer} />
        <Tooltip content="Hide the leads (the Start here button above brings them back)" relationship="label">
          <Button appearance="subtle" size="small" icon={<DismissRegular />} onClick={() => setHomeHidden('leads', true)} />
        </Tooltip>
      </div>
      <div className={styles.grid}>
        {LEADS.map((lead, i) => {
          const r = results[i];
          return (
            <Card key={lead.id} className={styles.card} aria-label={lead.title}>
              <Text weight="semibold">{lead.title}</Text>
              {r.status === 'success' ? (
                <span className={styles.count}>{formatCount(r.data)}</span>
              ) : r.status === 'error' ? (
                <Caption1 className={styles.pending}>Couldn’t count: {String(r.error)}</Caption1>
              ) : (
                <div className={styles.pending}>
                  <Spinner size="tiny" label={r.fetchStatus === 'fetching' ? 'Counting…' : 'Waiting…'} />
                </div>
              )}
              <Body1 className={styles.about}>{lead.about}</Body1>
              <div>
                <Button
                  size="small"
                  disabled={r.status === 'success' && r.data === 0}
                  onClick={() => void navigate({ to: '/detective', search: { ...lead.open, build: build.id } })}
                >
                  Show them
                </Button>
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
