// The Graph section: pick a file (name, Group/Name or SNO id), then explore its references as a graph.
import { lazy, Suspense, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Input,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Spinner,
  Subtitle2,
  Title2,
  tokens,
} from '@fluentui/react-components';
import { DocumentRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { entityHeader, resolveEntity } from '../api';
import { useBuilds } from '../builds';
import { groupColor } from '../groups';
import { usePinned, useRecent } from '../recent';
import { PageHeader } from './PageHeader';
import { EntityList } from './home/EntityList';
import { nameOf } from '../names';

const GraphView = lazy(() => import('../graph/GraphView'));

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: '12px' },
  titleRow: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 },
  title: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dot: { width: '12px', height: '12px', borderRadius: '50%', flexShrink: 0 },
  spacer: { flex: '1 1 auto' },
  picker: { display: 'flex', gap: '8px', alignItems: 'center', maxWidth: '640px' },
  input: { flex: '1 1 auto' },
  lists: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '24px', maxWidth: '1100px' },
  muted: { color: tokens.colorNeutralForeground3 },
  mono: { fontFamily: tokens.fontFamilyMonospace },
});

export interface GraphSearch {
  build?: string;
  sno?: number;
  /** Start at this depth (1–3) and direction instead of the defaults. */
  depth?: number;
  dir?: 'out' | 'in' | 'both';
  /** Open "Find a path" (and, with `path`, run it to that file). */
  find?: boolean;
  path?: string;
}

function FilePicker({ buildId, onPick }: { buildId: string; onPick: (sno: number) => void }) {
  const styles = useStyles();
  const [text, setText] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const go = async () => {
    const key = text.trim();
    if (!key) return;
    try {
      const sno = await resolveEntity(buildId, key);
      if (sno === null) setMessage(`Nothing called “${key}” in this build. Try the exact internal name, Group/Name or an SNO id.`);
      else onPick(sno);
    } catch (e) {
      setMessage(String(e));
    }
  };
  return (
    <>
      <div className={styles.picker}>
        <Input
          className={styles.input}
          placeholder="Internal name, Group/Name or SNO id"
          data-help="graph-pick-file"
          value={text}
          onChange={(_, d) => {
            setText(d.value);
            setMessage(null);
          }}
          onKeyDown={(e) => e.key === 'Enter' && void go()}
        />
        <Button appearance="primary" onClick={() => void go()}>
          Show graph
        </Button>
      </div>
      {message && (
        <MessageBar intent="warning">
          <MessageBarBody>{message}</MessageBarBody>
        </MessageBar>
      )}
    </>
  );
}

export function GraphPage() {
  const styles = useStyles();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as GraphSearch;
  const { selected, builds } = useBuilds();
  const buildId = search.build ?? selected?.id ?? null;
  const sno = search.sno;
  const recent = useRecent().filter((e) => e.build === buildId);
  const pinned = usePinned().filter((e) => e.build === buildId);

  const { data: header } = useQuery({
    queryKey: ['header', buildId, sno],
    queryFn: () => entityHeader(buildId!, sno!),
    enabled: Boolean(buildId) && sno !== undefined,
  });

  const show = (target: number) => void navigate({ to: '/graph', search: { build: buildId ?? undefined, sno: target } });
  const openFile = (target: number) =>
    void navigate({ to: '/entity/$build/$sno', params: { build: buildId!, sno: String(target) } });

  if (!buildId) {
    return (
      <>
        <PageHeader title="Graph" description="Open any file as a reference graph." help="page.graph" />
        <Body1>
          {builds.length === 0 ? 'Index a build on the Home page first.' : 'No build is ready yet; wait for indexing to finish.'}
        </Body1>
      </>
    );
  }

  if (sno === undefined) {
    return (
      <div className={styles.page}>
        <PageHeader
          title="Graph"
          help="page.graph"
          description="Pick a file to see what it references and what references it, a few steps out. Double-click a node to expand it."
        />
        <FilePicker buildId={buildId} onPick={show} />
        <div className={styles.lists}>
          {pinned.length > 0 && (
            <section>
              <Subtitle2>Pinned</Subtitle2>
              <EntityList items={pinned} onPick={(e) => show(e.sno)} />
            </section>
          )}
          {recent.length > 0 && (
            <section>
              <Subtitle2>Recent</Subtitle2>
              <EntityList items={recent.slice(0, 12)} onPick={(e) => show(e.sno)} />
            </section>
          )}
        </div>
      </div>
    );
  }

  const name = header?.file?.name ?? header?.toc?.name ?? null;
  const group = header?.file?.group ?? header?.toc?.group ?? null;
  return (
    <div className={styles.page}>
      <div className={styles.titleRow}>
        <span className={styles.dot} style={{ backgroundColor: groupColor(group) }} />
        <Title2 as="h1" className={mergeClasses('hc-name', styles.title)}>
          {nameOf(header?.file?.display, name, sno)}
        </Title2>
        <Caption1 className={styles.mono}>
          {group ?? '?'}/{name ?? '?'}
        </Caption1>
        <div className={styles.spacer} />
        <Button icon={<DocumentRegular />} onClick={() => openFile(sno)}>
          Open file
        </Button>
        <Button appearance="subtle" onClick={() => void navigate({ to: '/graph', search: { build: buildId } })}>
          Pick another
        </Button>
      </div>
      <Suspense fallback={<Spinner size="small" label="Loading the graph…" />}>
        <GraphView
          key={`${sno}|${search.depth ?? ''}|${search.dir ?? ''}|${search.path ?? ''}|${search.find ? 1 : 0}`}
          buildId={buildId}
          rootSno={sno}
          rootName={name ?? undefined}
          onOpen={openFile}
          initial={{ depth: search.depth, direction: search.dir, pathOpen: search.find || Boolean(search.path), path: search.path }}
        />
      </Suspense>
    </div>
  );
}
