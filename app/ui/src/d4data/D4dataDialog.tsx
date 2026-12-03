// "Get d4data" and "Update d4data": the app's only network action. Every run is confirmed here first; the clone goes
// into a new or empty folder the user picks, and updates are offered only for clones the app made.
import { useEffect, useState } from 'react';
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
  makeStyles,
  MessageBar,
  MessageBarBody,
  ProgressBar,
  Spinner,
  tokens,
} from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { pickFolder, reindexBuild, startSnapshot } from '../api';
import { useBuilds } from '../builds';
import { formatBytes } from '../format';
import {
  D4DATA_REPO,
  d4dataCancel,
  d4dataClone,
  d4dataGit,
  d4dataJob,
  d4dataStatus,
  d4dataTarget,
  d4dataUpdate,
  insideClone,
  onD4dataEvent,
  progressText,
  type CloneTarget,
  type D4dataEvent,
  type GitProgress,
  type JobKind,
  type Outcome,
} from './api';

export type D4dataMode = { kind: 'get' } | { kind: 'update'; folder: string };

type Step =
  | { name: 'intro' }
  | { name: 'confirm'; target: CloneTarget }
  | { name: 'running'; kind: JobKind; folder: string; progress: GitProgress | null }
  | { name: 'done'; kind: JobKind; outcome: Outcome }
  | { name: 'failed'; kind: JobKind; message: string; cancelled: boolean };

/** How many d4data dialogs are open; the Shell's watcher toasts results only when none is. */
let openDialogs = 0;
export function d4dataDialogOpen(): boolean {
  return openDialogs > 0;
}

const useStyles = makeStyles({
  content: { display: 'flex', flexDirection: 'column', gap: '12px' },
  path: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, wordBreak: 'break-all' },
  muted: { color: tokens.colorNeutralForeground3 },
  code: {
    margin: 0,
    padding: '8px 10px',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    whiteSpace: 'pre-wrap',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundPressed,
  },
  row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
});

function commitLine(o: { version: string | null; head: { hash: string; date: string; subject: string } | null }) {
  const parts = [o.version ?? 'unknown version'];
  if (o.head) parts.push(`commit ${o.head.hash} from ${o.head.date.slice(0, 10)}`);
  return parts.join(', ');
}

export function D4dataDialog({
  open,
  onOpenChange,
  mode,
  onAddBuild,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: D4dataMode;
  /** After a clone: add its JSON folder as a build. */
  onAddBuild?: (jsonFolder: string) => void;
}) {
  const styles = useStyles();
  const { builds, refresh } = useBuilds();
  const [step, setStep] = useState<Step>({ name: 'intro' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const git = useQuery({ queryKey: ['d4dataGit'], queryFn: d4dataGit, enabled: open, staleTime: 60_000 });
  const updateFolder = mode.kind === 'update' ? mode.folder : null;
  const status = useQuery({
    queryKey: ['d4dataStatus', updateFolder],
    queryFn: () => d4dataStatus(updateFolder ?? ''),
    enabled: open && !!updateFolder,
  });

  // Pick up a job that's already running when the dialog opens (or drop a "running" step whose job ended while it
  // was closed: the watcher toasted that result), and follow every job's events.
  useEffect(() => {
    if (!open) return;
    openDialogs += 1;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void d4dataJob().then((job) => {
      if (disposed) return;
      if (job) setStep({ name: 'running', kind: job.kind, folder: job.folder, progress: job.progress });
      else setStep((s) => (s.name === 'running' ? { name: 'intro' } : s));
    });
    void onD4dataEvent((event: D4dataEvent) => {
      if (event.type === 'progress')
        setStep({ name: 'running', kind: event.kind, folder: event.folder, progress: event.progress });
      else if (event.type === 'done') setStep({ name: 'done', kind: event.kind, outcome: event.outcome });
      else setStep({ name: 'failed', kind: event.kind, message: event.message, cancelled: event.cancelled });
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      openDialogs -= 1;
      disposed = true;
      unlisten?.();
    };
  }, [open]);

  const close = () => {
    onOpenChange(false);
    if (step.name !== 'running') {
      setStep({ name: 'intro' });
      setError(null);
    }
  };

  const choose = async () => {
    setError(null);
    try {
      const picked = await pickFolder();
      if (!picked) return;
      setBusy(true);
      setStep({ name: 'confirm', target: await d4dataTarget(picked) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const startClone = async (target: CloneTarget) => {
    setError(null);
    setBusy(true);
    try {
      const folder = await d4dataClone(target.folder);
      setStep({ name: 'running', kind: 'clone', folder, progress: null });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const startUpdate = async (folder: string) => {
    setError(null);
    setBusy(true);
    try {
      await d4dataUpdate(folder);
      setStep({ name: 'running', kind: 'update', folder, progress: null });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const gitMissing = git.data === null && !git.isLoading;
  const cloneFolder = step.name === 'done' ? step.outcome.status.folder : updateFolder;
  const inClone = cloneFolder ? builds.filter((b) => insideClone(b.root, cloneFolder)) : [];
  const unsnapshotted = inClone.filter((b) => !b.snapshot?.current);
  const packing = inClone.some((b) => b.snapshotRunning);

  let title = mode.kind === 'get' ? 'Get d4data' : 'Update d4data';
  let body: React.ReactNode = null;
  let actions: React.ReactNode = null;

  if (step.name === 'running') {
    title = step.kind === 'clone' ? 'Getting d4data' : 'Updating d4data';
    const p = step.progress;
    body = (
      <>
        <Body1>
          Working in <span className={styles.path}>{step.folder}</span>
        </Body1>
        <ProgressBar value={p?.percent != null ? p.percent / 100 : undefined} thickness="large" />
        <Caption1 aria-live="polite">{p ? progressText(p) : 'Starting git…'}</Caption1>
        <Caption1 className={styles.muted}>
          You can close this window; the download keeps going and this shows it again when you come back.
        </Caption1>
      </>
    );
    actions = (
      <>
        <Button onClick={() => void d4dataCancel()}>Stop</Button>
        <Button appearance="primary" onClick={() => onOpenChange(false)}>
          Hide
        </Button>
      </>
    );
  } else if (step.name === 'done') {
    const o = step.outcome;
    const cloned = step.kind === 'clone';
    title = o.upToDate ? 'd4data is up to date' : cloned ? 'd4data is ready' : 'd4data updated';
    body = (
      <>
        <Body1>
          {o.upToDate ? 'Nothing new: ' : cloned ? 'Downloaded ' : 'Now at '}
          {commitLine(o.status)}
          {o.status.head?.subject ? ` (“${o.status.head.subject}”)` : ''}.
        </Body1>
        <Caption1 className={styles.path}>{o.status.folder}</Caption1>
        {!o.upToDate &&
          inClone.map((b) => (
            <div key={b.id} className={styles.row}>
              <Body1>The files of “{b.label}” changed, so its index is out of date.</Body1>
              <Button
                size="small"
                onClick={() =>
                  void reindexBuild(b.id)
                    .then(refresh)
                    .catch((e: unknown) => setError(String(e)))
                }
              >
                Update its index
              </Button>
            </div>
          ))}
      </>
    );
    actions = (
      <>
        <Button onClick={close}>Close</Button>
        {cloned && o.status.jsonFolder && onAddBuild && (
          <Button
            appearance="primary"
            onClick={() => {
              const folder = o.status.jsonFolder!;
              close();
              onAddBuild(folder);
            }}
          >
            Add as a build…
          </Button>
        )}
      </>
    );
  } else if (step.name === 'failed') {
    title = step.cancelled ? 'Stopped' : 'That didn’t work';
    body = (
      <MessageBar intent={step.cancelled ? 'info' : 'error'}>
        <MessageBarBody>
          {step.cancelled
            ? step.kind === 'clone'
              ? 'Stopped. The partial download was removed.'
              : 'Stopped. Run the update again to finish it.'
            : step.message}
        </MessageBarBody>
      </MessageBar>
    );
    actions = (
      <>
        <Button onClick={close}>Close</Button>
        <Button appearance="primary" onClick={() => setStep({ name: 'intro' })}>
          Start again
        </Button>
      </>
    );
  } else if (mode.kind === 'get' && step.name === 'confirm') {
    const t = step.target;
    const short = t.freeBytes !== null && t.freeBytes < t.neededBytes;
    body = (
      <>
        <Body1>
          Download d4data from <strong>{D4DATA_REPO}</strong> into:
        </Body1>
        <div className={styles.path}>{t.folder}</div>
        <Body1>
          About 0.7 GB is downloaded (only the latest commit) and about 21 GB of files are written there. Free on that
          drive: {t.freeBytes !== null ? formatBytes(t.freeBytes) : 'unknown'}.
        </Body1>
        {short && (
          <MessageBar intent="error">
            <MessageBarBody>Not enough free space: a clone needs about {formatBytes(t.neededBytes)}.</MessageBarBody>
          </MessageBar>
        )}
        <Caption1 className={styles.muted}>
          It can take a while; writing about 900,000 files is slowed down by antivirus scanning.
        </Caption1>
      </>
    );
    actions = (
      <>
        <Button onClick={() => setStep({ name: 'intro' })}>Back</Button>
        <Button appearance="primary" disabled={busy || short} onClick={() => void startClone(t)}>
          Download d4data
        </Button>
      </>
    );
  } else if (mode.kind === 'get') {
    body = (
      <>
        <Body1>
          d4data is the community repository of Diablo IV game files converted to JSON ({D4DATA_REPO}). Horadric Codex
          can download it for you with Git for Windows: about 0.7 GB to download and about 21 GB on disk, in a new or
          empty folder you pick.
        </Body1>
        <Body1>
          This is the only thing the app ever downloads, and only after you confirm it on the next step. Updating it
          later downloads just the newest commit.
        </Body1>
        {git.isLoading && <Spinner size="tiny" label="Looking for Git for Windows…" />}
        {git.data && <Caption1 className={styles.muted}>Found {git.data.version}.</Caption1>}
        {gitMissing && (
          <MessageBar intent="warning">
            <MessageBarBody>
              Git for Windows isn’t installed. Install it from git-scm.com (any recent version), then open this again.
            </MessageBarBody>
          </MessageBar>
        )}
      </>
    );
    actions = (
      <>
        <Button onClick={close}>Cancel</Button>
        <Button appearance="primary" disabled={busy || !git.data} onClick={() => void choose()}>
          Choose a folder…
        </Button>
      </>
    );
  } else {
    // update: what's there, whether the app may change it, and the snapshot offer
    const s = status.data;
    const blocked = !s
      ? null
      : !s.madeByApp
        ? 'notOurs'
        : !s.isRepo
          ? 'notRepo'
          : (s.localEdits ?? 1) > 0
            ? 'edits'
            : null;
    body = (
      <>
        {status.isLoading && <Spinner size="tiny" label="Reading the clone…" />}
        {s && (
          <>
            <Body1>
              <span className={styles.path}>{s.folder}</span> holds {commitLine(s)}.
            </Body1>
            {blocked === 'notOurs' && (
              <>
                <MessageBar intent="info">
                  <MessageBarBody>
                    This copy wasn’t made by Horadric Codex, so the app won’t change it. To update it yourself, run
                    these in that folder:
                  </MessageBarBody>
                </MessageBar>
                <pre className={styles.code}>{'git fetch --depth 1 origin master\ngit reset --hard origin/master'}</pre>
              </>
            )}
            {blocked === 'notRepo' && (
              <MessageBar intent="warning">
                <MessageBarBody>This folder isn’t a git clone any more, so it can’t be updated.</MessageBarBody>
              </MessageBar>
            )}
            {blocked === 'edits' && (
              <MessageBar intent="warning">
                <MessageBarBody>
                  {s.localEdits === null
                    ? 'Git couldn’t read this clone’s state.'
                    : `${s.localEdits} file${s.localEdits === 1 ? ' has' : 's have'} local edits. Updating would overwrite them, so it’s stopped. Run “git status” in that folder to see them.`}
                </MessageBarBody>
              </MessageBar>
            )}
            {!blocked && (
              <Body1>
                Check {D4DATA_REPO} for a newer commit and update this copy? Only the latest commit is downloaded
                (usually a few hundred MB), then the changed files are rewritten, which can take several minutes.
              </Body1>
            )}
            {!blocked &&
              unsnapshotted.map((b) => (
                <div key={b.id} className={styles.row}>
                  <Body1>
                    “{b.label}” is indexed from this copy. Keep a snapshot first so it stays readable and comparable
                    after the update.
                  </Body1>
                  <Button
                    size="small"
                    disabled={b.snapshotRunning || b.running}
                    onClick={() =>
                      void startSnapshot(b.id)
                        .then(refresh)
                        .catch((e: unknown) => setError(String(e)))
                    }
                  >
                    {b.snapshotRunning ? 'Keeping a snapshot…' : 'Keep a snapshot'}
                  </Button>
                </div>
              ))}
          </>
        )}
        {gitMissing && (
          <MessageBar intent="warning">
            <MessageBarBody>Git for Windows isn’t installed, so the clone can’t be updated.</MessageBarBody>
          </MessageBar>
        )}
      </>
    );
    actions = (
      <>
        <Button onClick={close}>{blocked ? 'Close' : 'Cancel'}</Button>
        {!blocked && s && (
          <Button
            appearance="primary"
            disabled={busy || !git.data || packing}
            onClick={() => void startUpdate(s.folder)}
          >
            {packing ? 'Waiting for the snapshot…' : 'Update d4data'}
          </Button>
        )}
      </>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(_, d) => (d.open ? onOpenChange(true) : close())}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent className={styles.content}>
            {body}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>{actions}</DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
