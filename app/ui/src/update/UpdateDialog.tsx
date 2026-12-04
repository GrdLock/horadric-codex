// "Update available" → this dialog: download the newer version's installer (its signature is checked in Rust), then
// install it, which closes the app and starts it again. Nothing happens until the user clicks.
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
  Field,
  Link,
  MessageBar,
  MessageBarBody,
  ProgressBar,
} from '@fluentui/react-components';
import { invoke } from '@tauri-apps/api/core';
import {
  cancelUpdateDownload,
  downloadUpdate,
  installUpdate,
  onDownloadProgress,
  onOpenUpdateDialog,
  openRelease,
  useUpdateStatus,
  type DownloadProgress,
} from './update';
import type { RunningJob } from '../shell/QuitGuard';

type Phase = 'ask' | 'downloading' | 'ready' | 'installing';

function mb(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function UpdateDialog() {
  const { data: status } = useUpdateStatus();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('ask');
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<RunningJob[]>([]);

  useEffect(
    () =>
      onOpenUpdateDialog(() => {
        setError(null);
        setOpen(true);
        invoke<RunningJob[]>('jobs_running')
          .then(setJobs)
          .catch(() => setJobs([]));
      }),
    [],
  );

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void onDownloadProgress(setProgress).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const latest = status?.latest;
  if (!status || !latest) return null;
  const size = latest.installer?.size ?? 0;

  const download = () => {
    setPhase('downloading');
    setError(null);
    setProgress({ received: 0, total: size });
    downloadUpdate()
      .then(() => setPhase('ready'))
      .catch((e: unknown) => {
        setPhase('ask');
        const msg = String(e);
        if (msg !== 'cancelled') setError(msg);
      });
  };
  const install = () => {
    setPhase('installing');
    setError(null);
    installUpdate().catch((e: unknown) => {
      setPhase('ready');
      setError(String(e));
    });
  };
  const close = () => {
    if (phase === 'downloading') void cancelUpdateDownload();
    if (phase !== 'installing') setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && close()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Update to {latest.version}</DialogTitle>
          <DialogContent>
            <Body1 as="p">
              You have {status.current}. {phase === 'ready' ? 'The update is downloaded and checked.' : `The installer is ${mb(size)}.`}{' '}
              Installing closes the app, updates it and starts it again; your builds, notebooks and settings stay as they
              are.
            </Body1>
            {phase === 'downloading' && progress && (
              <Field validationMessage={`${mb(progress.received)} of ${mb(progress.total)}`} validationState="none">
                <ProgressBar value={progress.total > 0 ? Math.min(1, progress.received / progress.total) : undefined} />
              </Field>
            )}
            {jobs.length > 0 && phase !== 'installing' && (
              <MessageBar intent="warning">
                <MessageBarBody>
                  {jobs.length === 1 ? 'A job is' : `${jobs.length} jobs are`} still running. Installing stops{' '}
                  {jobs.length === 1 ? 'it' : 'them'}; indexing, snapshots and compares pick up again next time.
                </MessageBarBody>
              </MessageBar>
            )}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Caption1>
              The download is checked against a signature before anything runs.{' '}
              <Link onClick={() => void openRelease(latest.tag)}>Release page</Link>
            </Caption1>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" disabled={phase === 'installing'} onClick={close}>
              {phase === 'downloading' ? 'Cancel' : 'Not now'}
            </Button>
            {phase === 'ask' && (
              <Button appearance="primary" onClick={download}>
                Download
              </Button>
            )}
            {(phase === 'ready' || phase === 'installing') && (
              <Button appearance="primary" disabled={phase === 'installing'} onClick={install}>
                {phase === 'installing' ? 'Installing…' : 'Install and restart'}
              </Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
