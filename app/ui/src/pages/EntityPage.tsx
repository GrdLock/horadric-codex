// One file: header, then tabs for its fields, what it references, what references it, its strings, its logic
// (conditions, quest flow, entrances), the raw text and a reference graph. The tab is part of the URL so
// back/forward and links keep it.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
  Spinner,
  Switch,
  Tab,
  TabList,
  Title2,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import {
  ArrowCollapseAllRegular,
  ArrowExpandAllRegular,
  CopyRegular,
  FlowchartRegular,
  ImageMultipleRegular,
  MapRegular,
  PinFilled,
  PinRegular,
  DocumentSearchRegular,
  DismissRegular,
} from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { entityHeader, jsonFind, type EntityHeader } from '../api';
import { formatBytes, formatCount } from '../format';
import { groupColor, STATUS_TEXT } from '../groups';
import { plainText } from '../markup';
import { addRecent, togglePin, useIsPinned } from '../recent';
import { EXPAND_ALL_MAX_BYTES, JsonTree, type JsonTreeHandle } from './entity/JsonTree';
import { FileBadges } from './entity/FileBadges';
import { HistoryView } from './entity/HistoryView';
import { MODEL_GROUPS, ModelTab } from './entity/ModelTab';
import { LOGIC_TAB_LABEL, LogicView } from './entity/LogicView';
import { PlacementsView } from './entity/PlacementsView';
import { placeLink, sceneOnMap } from '../map/links';
import { RawView } from './entity/RawView';
import { RefChip, type OpenAt } from './entity/RefChip';
import { RowPanel } from './entity/RowPanel';
import { MarkerPanel } from './entity/MarkerGates';
import { RefsIn } from './entity/RefsIn';
import { RefsOut } from './entity/RefsOut';
import { StringsView } from './entity/StringsView';
import { VersionsView } from './entity/VersionsView';
import { UnusualView } from './entity/UnusualView';
import { WorldMapMenu } from './entity/WorldMapMenu';
import { EntityIcon } from '../textures/EntityIcon';
import { useBuildLabel } from '../builds';
import { AddToNotebook } from '../notebooks/AddToNotebook';
import { TripwireDialog, WatchThis, type TripwireSeed } from './detective/TripwireDialog';
import { fileBlock } from '../notebooks/blocks';
import { nameOf } from '../names';
import { HelpButton } from '../help/HelpButton';
import { entityKind } from '../help/topics';
import { SummaryView } from './entity/SummaryView';

// sigma needs WebGL; load it only when the graph tab opens (and never in jsdom tests).
const GraphView = lazy(() => import('../graph/GraphView'));

/** Groups whose files can have versions (markers on one spot picked by condition). */
const VERSION_GROUPS = new Set(['MarkerSet', 'Actor']);

export const ENTITY_TABS = ['summary', 'fields', 'refs', 'in', 'strings', 'logic', 'places', 'versions', 'unusual', 'model', 'history', 'raw', 'graph'] as const;
export type EntityTab = (typeof ENTITY_TABS)[number];

export interface EntitySearch {
  tab?: EntityTab;
  /** The search that opened this file directly (it named exactly this file). */
  found?: string;
  /** A GameBalance row to open the fields at (`#row=Name`). */
  row?: string;
  /** A MarkerSet marker nID to open the fields at. */
  marker?: number;
}

const TAB_LABEL: Record<EntityTab, string> = {
  summary: 'Summary',
  fields: 'Fields',
  refs: 'References',
  in: 'Referenced by',
  strings: 'Strings',
  logic: 'Logic',
  places: 'Placements',
  versions: 'Versions',
  unusual: 'Unusual',
  model: 'Model',
  history: 'History',
  raw: 'Raw',
  graph: 'Graph',
};

/** Single-key shortcuts for the tabs (shown in the shortcuts dialog). */
export const TAB_KEYS: Record<string, EntityTab> = {
  a: 'summary',
  f: 'fields',
  o: 'refs',
  i: 'in',
  s: 'strings',
  c: 'logic',
  l: 'places',
  h: 'history',
  m: 'model',
  r: 'raw',
  g: 'graph',
};

/** Tabs that work for files whose contents aren't in the export (encrypted, not exported, missing). */
const WITHOUT_FILE = new Set<EntityTab>(['summary', 'in', 'places', 'history', 'graph']);

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: '12px' },
  tabRow: { display: 'flex', alignItems: 'center', gap: '4px' },
  header: { display: 'flex', flexDirection: 'column', gap: '4px' },
  titleRow: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 },
  title: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dot: { width: '12px', height: '12px', borderRadius: '50%', flexShrink: 0 },
  facts: { display: 'flex', flexWrap: 'wrap', gap: '4px 16px', color: tokens.colorNeutralForeground2 },
  mono: { fontFamily: tokens.fontFamilyMonospace },
  actions: { display: 'flex', gap: '4px', marginLeft: 'auto', flexShrink: 0 },
  chips: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
  muted: { color: tokens.colorNeutralForeground3 },
  body: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, gap: '8px' },
  toolbar: { display: 'flex', alignItems: 'center', gap: '8px' },
});

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

function titleOf(h: EntityHeader): string {
  return nameOf(h.file?.display, h.file?.name ?? h.toc?.name, h.sno);
}

/** Explains files whose contents can't be shown. */
function StatusNotice({ header }: { header: EntityHeader }) {
  if (header.status === 'ok') return null;
  const group = header.toc?.group ?? 'its group';
  let title = STATUS_TEXT[header.status] ?? header.status;
  let text: string;
  switch (header.status) {
    case 'encrypted':
      title = 'Encrypted';
      text = `This file is encrypted in this build${header.toc?.keyId ? ` (key ${header.toc.keyId})` : ''}, so its contents can't be read. What references it is listed below.`;
      break;
    case 'notExported':
      text = `d4data doesn't export the ${group} group, so this file's contents aren't in the JSON folder.`;
      break;
    case 'replaced':
      text = 'The export marks this SNO as replaced; there is no file for it.';
      break;
    default:
      text = 'No file with this SNO is in this build. Other files still reference it.';
  }
  return (
    <MessageBar intent="warning">
      <MessageBarBody>
        <MessageBarTitle>{title}</MessageBarTitle>
        {text}
      </MessageBarBody>
    </MessageBar>
  );
}

export function EntityPage() {
  const styles = useStyles();
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as { build?: string; sno?: string };
  const search = useSearch({ strict: false }) as EntitySearch;
  const buildId = params.build ?? '';
  const sno = Number(params.sno);
  const [clean, setClean] = useState(true);
  const treeRef = useRef<JsonTreeHandle | null>(null);
  const [watchSeed, setWatchSeed] = useState<TripwireSeed | null>(null);
  const onTreeReady = useCallback((h: JsonTreeHandle) => {
    treeRef.current = h;
  }, []);

  const { data: header, isLoading, error } = useQuery({
    queryKey: ['header', buildId, sno],
    queryFn: () => entityHeader(buildId, sno),
    enabled: Boolean(buildId) && Number.isFinite(sno),
  });
  const pinned = useIsPinned(buildId, sno);
  const hasFile = Boolean(header?.file);
  const logicKind = header?.logic ?? null;
  // Files open on their summary; a link to a row or marker opens the fields at it.
  const defaultTab: EntityTab = search.row !== undefined || search.marker !== undefined ? 'fields' : 'summary';
  const available = (t: EntityTab) =>
    t === 'logic'
      ? logicKind !== null
      : t === 'model'
        ? hasFile && MODEL_GROUPS.has(header?.file?.group ?? '')
        : t === 'versions'
          ? hasFile && VERSION_GROUPS.has(header?.file?.group ?? '')
        : hasFile || WITHOUT_FILE.has(t);
  const tab: EntityTab =
    search.tab && ENTITY_TABS.includes(search.tab) && (!header || available(search.tab)) ? search.tab : defaultTab;

  // a picked row or marker stays while you switch tabs (Referenced by filters to it)
  const at: OpenAt = useMemo(
    () => ({
      ...(search.row !== undefined ? { row: search.row } : {}),
      ...(search.marker !== undefined ? { marker: search.marker } : {}),
    }),
    [search.row, search.marker],
  );
  const setTab = useCallback(
    (next: EntityTab, keep: OpenAt = {}) =>
      void navigate({
        to: '/entity/$build/$sno',
        params: { build: buildId, sno: String(sno) },
        search: next === defaultTab ? { ...keep } : { tab: next, ...keep },
        replace: true,
      }),
    [navigate, buildId, sno, defaultTab],
  );

  /** Following a reference keeps the reference tabs open, so you can hop from file to file. A row or marker
   *  reference opens the target's fields at that row or marker. */
  const open = useCallback(
    (target: number, to?: OpenAt) =>
      void navigate({
        to: '/entity/$build/$sno',
        params: { build: buildId, sno: String(target) },
        search:
          to && (to.row !== undefined || to.marker !== undefined)
            ? { tab: 'fields', ...to }
            : tab === 'refs' || tab === 'in'
              ? { tab }
              : {},
      }),
    [navigate, buildId, tab],
  );

  const wantsSpot = search.row !== undefined || search.marker !== undefined;
  const spot = useQuery({
    queryKey: ['jsonFind', buildId, sno, search.row ?? null, search.marker ?? null],
    queryFn: () => jsonFind(buildId, sno, { row: search.row, marker: search.marker }),
    enabled: Boolean(buildId) && Number.isFinite(sno) && wantsSpot && tab === 'fields',
  });

  const buildLabel = useBuildLabel(buildId);
  const ref = header
    ? {
        build: buildId,
        sno,
        group: header.file?.group ?? header.toc?.group ?? null,
        name: header.file?.name ?? header.toc?.name ?? null,
        display: header.file?.display ?? null,
      }
    : null;

  useEffect(() => {
    if (ref) addRecent(ref);
    // Only when the header for a new file arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [header]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
      const key = event.key.toLowerCase();
      const next = TAB_KEYS[key];
      if (next && available(next)) {
        event.preventDefault();
        setTab(next, at);
      } else if (key === 'p' && ref) {
        event.preventDefault();
        togglePin(ref);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setTab, ref, hasFile, logicKind, at, header]);

  if (!Number.isFinite(sno)) return <Body1>That isn't an SNO id.</Body1>;
  if (isLoading) return <Spinner size="small" label="Opening…" />;
  if (error)
    return (
      <MessageBar intent="error">
        <MessageBarBody>{String(error)}</MessageBarBody>
      </MessageBar>
    );
  if (!header)
    return (
      <Body1>
        SNO {sno} isn't in this build: no file has it, the table of contents doesn't list it and nothing references it.
      </Body1>
    );

  const file = header.file;
  const group = file?.group ?? header.toc?.group ?? null;
  const name = file?.name ?? header.toc?.name ?? null;
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  const tabs = ENTITY_TABS.filter(available);

  let body;
  if (tab === 'summary') body = <SummaryView buildId={buildId} header={header} onOpen={open} onTab={(t) => setTab(t, at)} />;
  else if (tab === 'fields' && file) {
    body = (
      <>
        <div className={styles.toolbar} data-help="entity-fields-toolbar">
          <Switch label="Hide technical fields" checked={clean} onChange={(_, d) => setClean(d.checked)} />
          <Tooltip
            content={file.size > EXPAND_ALL_MAX_BYTES ? 'Too big to expand everything at once' : 'Expand all'}
            relationship="label"
          >
            <Button
              size="small"
              appearance="subtle"
              icon={<ArrowExpandAllRegular />}
              disabled={file.size > EXPAND_ALL_MAX_BYTES}
              onClick={() => treeRef.current?.expandAll()}
            />
          </Tooltip>
          <Tooltip content="Collapse all" relationship="label">
            <Button size="small" appearance="subtle" icon={<ArrowCollapseAllRegular />} onClick={() => treeRef.current?.collapseAll()} />
          </Tooltip>
        </div>
        {search.row !== undefined && (
          <RowPanel
            buildId={buildId}
            sno={sno}
            row={search.row}
            pointer={spot.data ?? null}
            finding={spot.isLoading}
            onOpen={open}
            onClear={() => setTab(tab)}
          />
        )}
        {search.marker !== undefined && !spot.isLoading && spot.data === null && (
          <MessageBar intent="warning">
            <MessageBarBody>This file has no marker #{search.marker}.</MessageBarBody>
          </MessageBar>
        )}
        {search.marker !== undefined && spot.data && (
          <MarkerPanel buildId={buildId} sno={sno} nid={search.marker} onOpen={open} onClear={() => setTab(tab)} />
        )}
        <JsonTree
          buildId={buildId}
          sno={sno}
          clean={clean}
          onOpen={open}
          onReady={onTreeReady}
          focus={spot.data ?? null}
          name={header.file ? `${header.file.group}/${header.file.name}` : undefined}
          onWatch={(pointer) =>
            header.file &&
            setWatchSeed({
              kind: 'fieldEquals',
              file: `${header.file.group}/${header.file.name}`,
              path: pointer.filter((k) => !/^\d+$/.test(k)).join('.'),
            })
          }
        />
      </>
    );
  } else if (tab === 'refs' && file) body = <RefsOut buildId={buildId} sno={sno} onOpen={open} />;
  else if (tab === 'in')
    body = <RefsIn buildId={buildId} sno={sno} onOpen={open} table={group === 'GameBalance'} row={search.row} />;
  else if (tab === 'strings' && file) body = <StringsView buildId={buildId} sno={sno} selfId={file.id} onOpen={open} />;
  else if (tab === 'logic' && logicKind) body = <LogicView buildId={buildId} sno={sno} name={titleOf(header)} onOpen={open} />;
  else if (tab === 'places') body = <PlacementsView buildId={buildId} sno={sno} onOpen={open} />;
  else if (tab === 'versions' && file) body = <VersionsView buildId={buildId} sno={sno} onOpen={open} />;
  else if (tab === 'unusual' && file) body = <UnusualView buildId={buildId} sno={sno} onOpen={open} />;
  else if (tab === 'model' && file) body = <ModelTab buildId={buildId} sno={sno} group={file.group} onOpen={open} />;
  else if (tab === 'history')
    body = (
      <HistoryView
        buildId={buildId}
        sno={sno}
        name={group && name ? `${group}/${name}` : `SNO ${sno}`}
        area={group === 'MarkerSet' && name ? { set: name } : group === 'Scene' && name ? { scene: name } : undefined}
      />
    );
  else if (tab === 'raw' && file) body = <RawView buildId={buildId} sno={sno} name={group && name ? `${group}/${name}` : `SNO ${sno}`} />;
  else if (tab === 'graph')
    body = (
      <Suspense fallback={<Spinner size="small" label="Loading the graph…" />}>
        <GraphView buildId={buildId} rootSno={sno} rootName={name ?? undefined} onOpen={open} />
      </Suspense>
    );

  return (
    <div className={styles.page}>
      <div className={styles.header} data-tour="file-header">
        <div className={styles.titleRow}>
          {header.icon && (
            <EntityIcon
              buildId={buildId}
              icon={header.icon}
              onOpen={() =>
                header.icon &&
                void navigate({
                  to: '/textures',
                  search: { build: buildId, sno: header.icon.texture, frame: header.icon.frame },
                })
              }
            />
          )}
          <span className={styles.dot} style={{ backgroundColor: groupColor(group) }} />
          <Title2 as="h1" className={mergeClasses('hc-name', styles.title)}>
            {titleOf(header)}
          </Title2>
          <div className={styles.actions}>
            <Tooltip content={pinned ? 'Unpin (P)' : 'Pin (P)'} relationship="label">
              <Button appearance="subtle" icon={pinned ? <PinFilled /> : <PinRegular />} onClick={() => ref && togglePin(ref)} />
            </Tooltip>
            {ref && (
              <AddToNotebook
                compact
                tour="header-notebook"
                newTitle={`Notes on ${titleOf(header)}`}
                make={() => [fileBlock({ ...ref, display: ref.display && plainText(ref.display), buildLabel })]}
              />
            )}
            {name && group && (
              <WatchThis
                buildId={buildId}
                seed={{ kind: group === 'Condition' || group === 'Quest' ? 'logicText' : 'refCount', file: `${group}/${name}` }}
              />
            )}
            {name && (
              <Tooltip content="Copy name" relationship="label">
                <Button appearance="subtle" icon={<CopyRegular />} onClick={() => copy(group ? `${group}/${name}` : name)} />
              </Tooltip>
            )}
            <Tooltip content="Open in Graph" relationship="label">
              <Button
                appearance="subtle"
                icon={<FlowchartRegular />}
                onClick={() => void navigate({ to: '/graph', search: { build: buildId, sno } })}
              />
            </Tooltip>
            <Tooltip content="Ids made around the same time" relationship="label">
              <Button
                appearance="subtle"
                icon={<DocumentSearchRegular />}
                onClick={() =>
                  void navigate({ to: '/detective', search: { tool: 'near', key: String(sno), build: buildId } })
                }
              />
            </Tooltip>
            {group === 'Texture' && file && (
              <Tooltip content="Open in Textures" relationship="label">
                <Button
                  appearance="subtle"
                  icon={<ImageMultipleRegular />}
                  onClick={() => void navigate({ to: '/textures', search: { build: buildId, sno } })}
                />
              </Tooltip>
            )}
            {(group === 'LevelArea' || group === 'Subzone') && (
              <Tooltip content="Show on map" relationship="label">
                <Button
                  appearance="subtle"
                  icon={<MapRegular />}
                  onClick={() => void navigate({ to: '/map', search: placeLink(buildId, sno) })}
                />
              </Tooltip>
            )}
            {group === 'World' && <WorldMapMenu buildId={buildId} world={sno} />}
            {group === 'Scene' && (
              <Tooltip content="Open in map" relationship="label">
                <Button
                  appearance="subtle"
                  icon={<MapRegular />}
                  onClick={() => void navigate({ to: '/map', search: sceneOnMap(buildId, sno) })}
                />
              </Tooltip>
            )}
          </div>
        </div>
        <div className={styles.facts}>
          <Caption1>
            <span className={styles.mono}>
              {group ?? '?'}/{name ?? '?'}
            </span>
          </Caption1>
          <Caption1>SNO {sno}</Caption1>
          {file?.typeName && <Caption1 className={styles.mono}>{file.typeName}</Caption1>}
          {file && <Caption1>{formatBytes(file.size)}</Caption1>}
          {file && (
            <Caption1>
              references {formatCount(file.outDeg)} · referenced by {formatCount(header.referencedBy)}
            </Caption1>
          )}
          {file?.parseError && <Caption1>could not be parsed</Caption1>}
        </div>
        <FileBadges buildId={buildId} sno={sno} onOpen={open} />
        {(header.stringLists.length > 0 || header.entity) && (
          <div className={styles.chips}>
            {header.entity && (
              <>
                <Caption1 className={styles.muted}>Text for</Caption1>
                <RefChip
                  kind="sno"
                  sno={header.entity.sno}
                  group={header.entity.group}
                  name={header.entity.name}
                  display={header.entity.display}
                  status="ok"
                  onOpen={open}
                />
              </>
            )}
            {header.stringLists.length > 0 && <Caption1 className={styles.muted}>Strings in</Caption1>}
            {header.stringLists.map((l) => (
              <RefChip key={l.id} kind="sno" sno={l.sno} group={l.group} name={l.name} display={null} status="ok" onOpen={open} />
            ))}
          </div>
        )}
      </div>
      {search.found && (
        <MessageBar intent="info">
          <MessageBarBody>Opened the file that “{search.found}” names exactly.</MessageBarBody>
          <MessageBarActions
            containerAction={
              <Button
                appearance="transparent"
                aria-label="Dismiss"
                icon={<DismissRegular />}
                onClick={() => setTab(tab, at)}
              />
            }
          >
            <Button size="small" onClick={() => void navigate({ to: '/search', search: { q: search.found } })}>
              Show all results
            </Button>
          </MessageBarActions>
        </MessageBar>
      )}
      <StatusNotice header={header} />
      <div className={styles.tabRow}>
        <TabList size="small" selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as EntityTab, at)} aria-label="Views">
          {tabs.map((t) => (
            <Tab key={t} value={t} data-help={`entity-tab-${t}`} data-tour={`entity-tab-${t}`}>
              {t === 'logic' && logicKind ? LOGIC_TAB_LABEL[logicKind] : TAB_LABEL[t]}
            </Tab>
          ))}
        </TabList>
        <HelpButton topic={`entity.${tab}`} kind={entityKind(group)} size="small" />
      </div>
      <div className={styles.body}>{body}</div>
      {watchSeed && <TripwireDialog buildId={buildId} seed={watchSeed} open onClose={() => setWatchSeed(null)} />}
    </div>
  );
}
