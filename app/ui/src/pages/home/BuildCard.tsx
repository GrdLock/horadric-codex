import { useRef, useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Card,
  CardHeader,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  makeStyles,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  ProgressBar,
  Subtitle2,
  tokens,
} from '@fluentui/react-components';
import {
  ArchiveRegular,
  ArrowDownloadRegular,
  ArrowSyncRegular,
  DatabaseRegular,
  DeleteRegular,
  DismissRegular,
  DocumentTextRegular,
  MoreHorizontalRegular,
  PlayRegular,
  RenameRegular,
} from '@fluentui/react-icons';
import {
  cancelIndex,
  buildData,
  cancelSnapshot,
  reindexBuild,
  removeBuild,
  removeSnapshot,
  renameBuild,
  startSnapshot,
  type BuildRow,
  type IndexProgress,
  type SnapshotProgress,
} from '../../api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { refreshBuildData, useBuildProgress, useBuilds, useSnapshotProgress } from '../../builds';
import { formatAgo, formatBytes, formatCount, formatDuration } from '../../format';
import { LogDialog } from './LogDialog';

const useStyles = makeStyles({
  card: { padding: '20px', gap: '12px' },
  removeBody: { display: 'flex', flexDirection: 'column', gap: '8px' },
  renameBody: { display: 'flex', flexDirection: 'column', gap: '12px' },
  icon: { fontSize: '28px', color: tokens.colorBrandForeground1 },
  // A badge never wraps its own text (the pill has a fixed height); several badges wrap onto new lines instead.
  badges: { display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end', '& > *': { whiteSpace: 'nowrap', flexShrink: 0 } },
  facts: {
    display: 'grid',
    gridTemplateColumns: 'max-content 1fr',
    columnGap: '16px',
    rowGap: '2px',
    color: tokens.colorNeutralForeground2,
  },
  path: { fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-all' },
  progress: { display: 'flex', flexDirection: 'column', gap: '6px' },
  // pushed to the bottom, so the buttons of cards side by side line up
  actions: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: 'auto' },
  error: { color: tokens.colorPaletteRedForeground1 },
  warning: { color: tokens.colorPaletteMarigoldForeground1 },
});

export const STEP_TEXT: Record<string, string> = {
  cleanup: 'Removing old entries',
  indexes: 'Building lookup indexes',
  toc: 'Reading the table of contents',
  references: 'Checking reference targets',
  strings: 'Linking strings to their files',
  degrees: 'Counting references',
  search: 'Building the search index',
  stats: 'Saving statistics',
  checks: "Comparing with d4data's reference lists",
};

function StateBadges({ build, running, packing }: { build: BuildRow; running: boolean; packing: boolean }) {
  const styles = useStyles();
  let badge;
  if (running) badge = <Badge appearance="tint" color="brand">Indexing</Badge>;
  else if (build.state === 'ready') badge = <Badge appearance="tint" color="success">Ready</Badge>;
  else if (build.state === 'cancelled') badge = <Badge appearance="tint" color="warning">Paused</Badge>;
  else if (build.state === 'outdated') badge = <Badge appearance="tint" color="warning">Needs re-indexing</Badge>;
  else badge = <Badge appearance="tint" color="warning">Interrupted</Badge>;
  return (
    <div className={styles.badges}>
      {badge}
      {build.partial && (
        <Badge appearance="outline" color="informative">
          Partial export
        </Badge>
      )}
      {packing && (
        <Badge appearance="tint" color="brand">
          Packing snapshot
        </Badge>
      )}
      {build.folderMissing &&
        (build.snapshot ? (
          <Badge appearance="outline" color="informative">
            Reading from snapshot
          </Badge>
        ) : (
          <Badge appearance="tint" color="danger">
            Folder missing
          </Badge>
        ))}
    </div>
  );
}

/** Rate and time left, measured from the first progress sample seen while reading files. */
function useRate(progress: IndexProgress | null) {
  const start = useRef<{ at: number; bytes: number; files: number } | null>(null);
  if (!progress || progress.phase !== 'parsing') {
    if (progress?.phase !== 'finalizing') start.current = null;
    return null;
  }
  const now = Date.now();
  if (!start.current) start.current = { at: now, bytes: progress.bytesDone, files: progress.filesDone };
  const seconds = (now - start.current.at) / 1000;
  if (seconds < 2) return null;
  const filesPerSec = (progress.filesDone - start.current.files) / seconds;
  const bytesPerSec = (progress.bytesDone - start.current.bytes) / seconds;
  const left = bytesPerSec > 0 ? ((progress.bytesTotal - progress.bytesDone) / bytesPerSec) * 1000 : null;
  return { filesPerSec, left };
}

function ProgressView({ progress }: { progress: IndexProgress }) {
  const styles = useStyles();
  const rate = useRate(progress);
  let text: string;
  let value: number | undefined;
  if (progress.phase === 'scanning') {
    text = 'Scanning folders…';
  } else if (progress.phase === 'parsing') {
    value = progress.bytesTotal > 0 ? progress.bytesDone / progress.bytesTotal : 0;
    text = `Reading files: ${formatCount(progress.filesDone)} of ${formatCount(progress.filesTotal)} (${Math.floor(value * 100)}%)`;
    if (rate) {
      text += ` · ${formatCount(Math.round(rate.filesPerSec))} files/s`;
      if (rate.left !== null) text += ` · about ${formatDuration(rate.left)} left`;
    }
  } else if (progress.phase === 'finalizing') {
    text = `Finishing: ${STEP_TEXT[progress.step ?? ''] ?? progress.step ?? ''}…`;
  } else {
    text = progress.phase === 'done' ? 'Done' : 'Cancelled';
    value = 1;
  }
  return (
    <div className={styles.progress}>
      <ProgressBar value={value} thickness="large" aria-label="Indexing progress" />
      <Caption1>
        {text}
        {progress.errors > 0 && <span className={styles.error}> · {formatCount(progress.errors)} errors</span>}
      </Caption1>
    </div>
  );
}

function SnapshotProgressView({ progress }: { progress: SnapshotProgress }) {
  const styles = useStyles();
  const value =
    progress.phase === 'packing' && progress.bytesTotal > 0 ? progress.bytesDone / progress.bytesTotal : undefined;
  const text =
    progress.phase === 'listing'
      ? 'Snapshot: listing files…'
      : `Snapshot: packing ${formatCount(progress.filesDone)} of ${formatCount(progress.filesTotal)} files (${Math.floor(
          (value ?? 0) * 100,
        )}%) · ${formatBytes(progress.packBytes)} so far`;
  return (
    <div className={styles.progress}>
      <ProgressBar value={value} thickness="large" aria-label="Snapshot progress" />
      <Caption1>
        {text}
        {progress.errors > 0 && <span className={styles.error}> · {formatCount(progress.errors)} unreadable</span>}
      </Caption1>
    </div>
  );
}

/** One line about the build's snapshot for the facts list. */
function snapshotText(build: BuildRow): string | null {
  const s = build.snapshot;
  if (!s) return null;
  let text = `${formatBytes(s.diskBytes)} holding ${formatCount(s.files)} files (${formatBytes(s.bytes)})`;
  if (s.madeAt !== null && s.state !== 'writing') text += ` · made ${formatAgo(s.madeAt)}`;
  if (s.state === 'writing') text += ' · unfinished';
  else if (s.state === 'partial') text += " · some files couldn't be read";
  else if (!s.current) text += ' · older than the index';
  return text;
}

export function BuildCard({
  build,
  d4dataClone = null,
  onUpdateD4data,
}: {
  build: BuildRow;
  /** The app-made d4data clone this build's folder sits in, if any. */
  d4dataClone?: string | null;
  onUpdateD4data?: (cloneFolder: string) => void;
}) {
  const styles = useStyles();
  const { refresh, lastEvent, lastSnapEvent } = useBuilds();
  const progress = useBuildProgress(build);
  const running = build.running || progress !== null;
  const snapProgress = useSnapshotProgress(build);
  const packing = build.snapshotRunning || snapProgress !== null;
  const snapFailed = lastSnapEvent[build.id]?.kind === 'failed' ? lastSnapEvent[build.id] : null;
  const snap = build.snapshot;
  const [confirmSnapshot, setConfirmSnapshot] = useState(false);
  const [confirmDropSnapshot, setConfirmDropSnapshot] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [dropLayouts, setDropLayouts] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const { data: stored = [] } = useQuery({
    queryKey: ['buildData', build.id],
    queryFn: () => buildData(build.id),
    enabled: confirmRemove,
    staleTime: 0,
  });
  const storedOthers = stored.filter((i) => i.kind !== 'layouts');
  const layouts = stored.find((i) => i.kind === 'layouts');
  const otherBytes = storedOthers.reduce((n, i) => n + i.bytes, 0);
  const compares = stored.filter((i) => i.kind === 'compare').length;
  const [logOpen, setLogOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failed = lastEvent[build.id]?.kind === 'failed' ? lastEvent[build.id] : null;

  const queryClient = useQueryClient();
  const act = (fn: () => Promise<unknown>) => {
    setError(null);
    fn()
      .then(refresh)
      .catch((e: unknown) => setError(String(e)));
  };

  const openRename = () => {
    setNewLabel(build.label);
    setRenameError(null);
    setRenaming(true);
  };
  const trimmed = newLabel.trim();
  const canRename = trimmed !== '' && trimmed !== build.label && !renameBusy;
  const saveRename = () => {
    if (!canRename) return;
    setRenameBusy(true);
    setRenameError(null);
    renameBuild(build.id, trimmed)
      .then(() => {
        setRenaming(false);
        refresh();
      })
      .catch((e: unknown) => setRenameError(String(e)))
      .finally(() => setRenameBusy(false));
  };

  return (
    <Card className={styles.card}>
      <CardHeader
        image={<DatabaseRegular className={styles.icon} />}
        header={<Subtitle2>{build.label}</Subtitle2>}
        description={<Caption1>{build.version ? `Version ${build.version}` : 'Version unknown'}</Caption1>}
        action={<StateBadges build={build} running={running} packing={packing} />}
      />

      <div className={styles.facts}>
        <Caption1>Files</Caption1>
        <Caption1>
          {build.files > 0 ? `${formatCount(build.files)} (${formatBytes(build.bytes)} of JSON)` : '—'}
        </Caption1>
        <Caption1>Index</Caption1>
        <Caption1>
          {formatBytes(build.indexBytes)}
          {build.indexedAt !== null && ` · updated ${formatAgo(build.indexedAt)}`}
          {build.indexMs !== null && ` in ${formatDuration(build.indexMs)}`}
        </Caption1>
        {build.encrypted > 0 && (
          <>
            <Caption1>Encrypted</Caption1>
            <Caption1>{formatCount(build.encrypted)} files can't be read (encrypted in this build)</Caption1>
          </>
        )}
        <Caption1>Folder</Caption1>
        <Caption1 className={styles.path}>
          {build.root}
          {build.folderMissing && <span className={styles.warning}> (not found)</span>}
        </Caption1>
        {snap && (
          <>
            <Caption1>Snapshot</Caption1>
            <Caption1>{snapshotText(build)}</Caption1>
          </>
        )}
      </div>

      {running && progress && <ProgressView progress={progress} />}
      {packing && snapProgress && <SnapshotProgressView progress={snapProgress} />}
      {build.folderMissing && !running && (
        <Body1>
          {snap
            ? "The export folder isn't there any more, so files are read from the snapshot."
            : "The export folder isn't there any more, so files can't be opened until it's back."}
        </Body1>
      )}
      {!running && build.state === 'cancelled' && (
        <Body1>Indexing was paused. Resume to finish; files already read are kept.</Body1>
      )}
      {!running && build.state === 'indexing' && (
        <Body1>Indexing stopped unexpectedly. Resume to finish; files already read are kept.</Body1>
      )}
      {!running && build.state === 'outdated' && (
        <Body1>This index was made by an older version of the app. Re-index to use it.</Body1>
      )}
      {failed?.kind === 'failed' && !running && <Caption1 className={styles.error}>{failed.error}</Caption1>}
      {snapFailed?.kind === 'failed' && !packing && (
        <Caption1 className={styles.error}>Snapshot: {snapFailed.error}</Caption1>
      )}
      {error && <Caption1 className={styles.error}>{error}</Caption1>}

      <div className={styles.actions}>
        {running ? (
          <Button icon={<DismissRegular />} onClick={() => act(() => cancelIndex(build.id))}>
            Cancel
          </Button>
        ) : build.state === 'ready' ? (
          <Button icon={<ArrowSyncRegular />} disabled={packing} onClick={() => act(() => reindexBuild(build.id))}>
            Update
          </Button>
        ) : (
          <Button
            appearance="primary"
            icon={<PlayRegular />}
            disabled={packing}
            onClick={() => act(() => reindexBuild(build.id))}
          >
            {build.state === 'outdated' ? 'Re-index' : 'Resume'}
          </Button>
        )}
        {packing && (
          <Button icon={<DismissRegular />} onClick={() => act(() => cancelSnapshot(build.id))}>
            Stop snapshot
          </Button>
        )}
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button appearance="subtle" icon={<MoreHorizontalRegular />} aria-label="More actions" />
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<DocumentTextRegular />} onClick={() => setLogOpen(true)}>
                Show log
              </MenuItem>
              <MenuItem icon={<RenameRegular />} disabled={running} onClick={openRename}>
                Rename…
              </MenuItem>
              {d4dataClone && onUpdateD4data && (
                <MenuItem
                  icon={<ArrowDownloadRegular />}
                  disabled={running}
                  onClick={() => onUpdateD4data(d4dataClone)}
                >
                  Update d4data…
                </MenuItem>
              )}
              {!snap && (
                <MenuItem
                  icon={<ArchiveRegular />}
                  disabled={running || packing || build.state !== 'ready' || build.folderMissing}
                  onClick={() => setConfirmSnapshot(true)}
                >
                  Keep a compressed copy…
                </MenuItem>
              )}
              {snap && (snap.state !== 'ready' || !snap.current) && (
                <MenuItem
                  icon={<ArchiveRegular />}
                  disabled={running || packing || build.state !== 'ready'}
                  onClick={() => act(() => startSnapshot(build.id))}
                >
                  {snap.state === 'writing' ? 'Resume snapshot' : 'Update snapshot'}
                </MenuItem>
              )}
              {snap && (
                <MenuItem icon={<DeleteRegular />} disabled={packing} onClick={() => setConfirmDropSnapshot(true)}>
                  Remove snapshot…
                </MenuItem>
              )}
              <MenuItem icon={<DeleteRegular />} disabled={running || packing} onClick={() => setConfirmRemove(true)}>
                Remove index…
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>

      <Dialog open={confirmSnapshot} onOpenChange={(_, d) => setConfirmSnapshot(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Keep a compressed copy of {build.label}?</DialogTitle>
            <DialogContent>
              Horadric Codex reads all {formatCount(build.files)} files once ({formatBytes(build.bytes)}) and packs them
              into the app data folder, in about 4 % of the space. The build then stays readable, comparable and
              re-indexable after its export folder is deleted or replaced by a newer export. The copy is updated
              whenever you update the index, and you can stop and resume it at any time.
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setConfirmSnapshot(false)}>
                Not now
              </Button>
              <Button
                appearance="primary"
                onClick={() => {
                  setConfirmSnapshot(false);
                  act(() => startSnapshot(build.id));
                }}
              >
                Keep a copy
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <Dialog open={confirmDropSnapshot} onOpenChange={(_, d) => setConfirmDropSnapshot(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Remove the snapshot of {build.label}?</DialogTitle>
            <DialogContent>
              This deletes {formatBytes(snap?.diskBytes ?? 0)} from the app data folder. The index stays.
              {build.folderMissing &&
                " The export folder isn't there any more, so this build's files can't be opened after this."}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setConfirmDropSnapshot(false)}>
                Keep it
              </Button>
              <Button
                appearance="primary"
                onClick={() => {
                  setConfirmDropSnapshot(false);
                  act(() => removeSnapshot(build.id));
                }}
              >
                Remove snapshot
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <Dialog open={confirmRemove} onOpenChange={(_, d) => setConfirmRemove(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Remove the index for {build.label}?</DialogTitle>
            <DialogContent className={styles.removeBody}>
              <Body1>
                This deletes {formatBytes(build.indexBytes + (snap?.diskBytes ?? 0) + otherBytes + (dropLayouts ? (layouts?.bytes ?? 0) : 0))}{' '}
                from the app data folder{snap ? ', the snapshot included' : ''}. Your export folder isn't touched, and
                you can index it again at any time.
              </Body1>
              {storedOthers.length > 0 && (
                <Body1>
                  Also removed:{' '}
                  {[
                    compares > 0 && `${compares} compare${compares === 1 ? '' : 's'} with other builds`,
                    stored.some((i) => i.kind === 'map') && 'its map cache',
                    stored.some((i) => i.kind === 'install') && 'its install choice in Settings → Map',
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  .
                </Body1>
              )}
              {layouts && (
                <Checkbox
                  checked={dropLayouts}
                  onChange={(_, d) => setDropLayouts(Boolean(d.checked))}
                  label={`Also delete its ${formatCount(layouts.files)} saved graph layout${layouts.files === 1 ? '' : 's'} (kept otherwise; Settings → Storage can remove them later)`}
                />
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setConfirmRemove(false)}>
                Keep it
              </Button>
              <Button
                appearance="primary"
                onClick={() => {
                  setConfirmRemove(false);
                  act(() => removeBuild(build.id, !dropLayouts).then(() => refreshBuildData(queryClient, build.id)));
                }}
              >
                Remove index
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <Dialog open={renaming} onOpenChange={(_, d) => setRenaming(d.open)}>
        <DialogSurface>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              saveRename();
            }}
          >
            <DialogBody>
              <DialogTitle>Rename {build.label}</DialogTitle>
              <DialogContent className={styles.renameBody}>
                <Body1>
                  Only the name changes: compares, the map cache and saved layouts stay with the build, and its folder
                  isn't touched.
                </Body1>
                <Field
                  label="Name"
                  validationState={renameError ? 'error' : 'none'}
                  validationMessage={renameError ?? undefined}
                >
                  <Input
                    autoFocus
                    value={newLabel}
                    maxLength={80}
                    onChange={(_, d) => {
                      setNewLabel(d.value);
                      setRenameError(null);
                    }}
                  />
                </Field>
              </DialogContent>
              <DialogActions>
                <Button appearance="secondary" onClick={() => setRenaming(false)}>
                  Cancel
                </Button>
                <Button appearance="primary" type="submit" disabled={!canRename}>
                  Rename
                </Button>
              </DialogActions>
            </DialogBody>
          </form>
        </DialogSurface>
      </Dialog>
      <LogDialog build={build} open={logOpen} onOpenChange={setLogOpen} />
    </Card>
  );
}
