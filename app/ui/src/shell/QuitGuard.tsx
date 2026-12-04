// Closing the window while a job runs: the Rust side holds the close back and sends `close-requested` with the jobs;
// this asks whether to stop them and quit. Stopping waits (bounded) for the jobs to clean up, then the app exits.
import { useEffect, useState } from 'react';
import {
  Body1,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Spinner,
} from '@fluentui/react-components';
import { invoke } from '@tauri-apps/api/core';
import { useBuilds } from '../builds';
import { inTauri } from '../tauri';

export interface RunningJob {
  kind: 'index' | 'snapshot' | 'compare' | 'clone' | 'update' | 'extract' | string;
  what: string;
}

const KIND: Record<string, string> = {
  index: 'Indexing',
  snapshot: 'Snapshot of',
  compare: 'Field compare',
  clone: 'Getting d4data into',
  update: 'Updating d4data in',
  extract: 'Building JSON into',
};

export function quitApp(): Promise<void> {
  return invoke('quit_app');
}

export function QuitGuard() {
  const { builds } = useBuilds();
  const [jobs, setJobs] = useState<RunningJob[] | null>(null);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    if (!inTauri()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen<RunningJob[]>('close-requested', (e) => setJobs(e.payload)).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      }),
    );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const label = (job: RunningJob) => {
    const name = job.kind === 'index' || job.kind === 'snapshot' ? (builds.find((b) => b.id === job.what)?.label ?? job.what) : job.what;
    return `${KIND[job.kind] ?? job.kind} ${name}`;
  };

  return (
    <Dialog open={jobs !== null} onOpenChange={(_, d) => !d.open && !stopping && setJobs(null)}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Stop it and quit?</DialogTitle>
          <DialogContent>
            <Body1>Still running:</Body1>
            <ul>
              {(jobs ?? []).map((j) => (
                <li key={`${j.kind}:${j.what}`}>
                  <Body1>{label(j)}</Body1>
                </li>
              ))}
            </ul>
            <Body1>
              Indexing, snapshots and compares pick up where they stopped next time. A d4data download that is stopped is
              removed and has to start again.
            </Body1>
          </DialogContent>
          <DialogActions>
            {stopping && <Spinner size="tiny" label="Stopping…" />}
            <Button appearance="secondary" disabled={stopping} onClick={() => setJobs(null)}>
              Keep running
            </Button>
            <Button
              appearance="primary"
              disabled={stopping}
              onClick={() => {
                setStopping(true);
                void quitApp().catch(() => setStopping(false));
              }}
            >
              Stop and quit
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
