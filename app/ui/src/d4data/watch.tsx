// Following d4data jobs outside the dialog: the running job for the Home page, and a toast with the result when the
// dialog isn't open (the job keeps going while the user is on another page). Also the daily new-commit check: asked
// once per app start, with a toast when a check made then finds a copy behind (Home has the Update button).
import { useEffect, useState } from 'react';
import { Link, Toast, ToastBody, ToastTitle, useToastController } from '@fluentui/react-components';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { APP_TOASTER } from '../shell/toast';
import { d4dataJob, onD4dataEvent, type JobState } from './api';
import { copyName, D4DATA_CHECK_KEY, useD4dataCheck } from './check';
import { d4dataDialogOpen } from './D4dataDialog';

/** The d4data job that's running now, if any. */
export function useD4dataJob(): JobState | null {
  const [job, setJob] = useState<JobState | null>(null);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void d4dataJob().then((j) => {
      if (!disposed) setJob(j);
    });
    void onD4dataEvent((e) => {
      if (e.type === 'progress') setJob({ kind: e.kind, folder: e.folder, progress: e.progress });
      else setJob(null);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  return job;
}

/** Mounted once in the Shell: refreshes clone state when a job ends and reports the result if nobody is watching. */
export function D4dataWatcher() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { dispatchToast } = useToastController(APP_TOASTER);
  const check = useD4dataCheck();
  const fresh = check.data?.fresh ? check.data : null;
  useEffect(() => {
    if (!fresh || fresh.behind.length === 0) return;
    const first = fresh.behind[0];
    dispatchToast(
      <Toast>
        <ToastTitle action={<Link onClick={() => void navigate({ to: '/' })}>Home</Link>}>d4data has a new commit</ToastTitle>
        <ToastBody>
          {fresh.behind.length === 1 ? copyName(first) : `${fresh.behind.length} of your d4data copies`} can be updated
          from Home.
        </ToastBody>
      </Toast>,
      { intent: 'info', timeout: 15_000 },
    );
  }, [fresh, navigate, dispatchToast]);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onD4dataEvent((e) => {
      if (e.type === 'progress') return;
      void client.invalidateQueries({ queryKey: ['d4dataClones'] });
      void client.invalidateQueries({ queryKey: ['d4dataStatus'] });
      void client.invalidateQueries({ queryKey: D4DATA_CHECK_KEY });
      if (d4dataDialogOpen()) return;
      const open = <Link onClick={() => void navigate({ to: '/' })}>Home</Link>;
      if (e.type === 'done') {
        const o = e.outcome;
        const what = o.upToDate
          ? 'd4data is up to date'
          : e.kind === 'clone'
            ? 'd4data is ready'
            : 'd4data updated';
        dispatchToast(
          <Toast>
            <ToastTitle action={open}>{what}</ToastTitle>
            <ToastBody>
              {o.status.version ?? 'Unknown version'} in {o.status.folder}
            </ToastBody>
          </Toast>,
          { intent: 'success', timeout: 10_000 },
        );
      } else {
        dispatchToast(
          <Toast>
            <ToastTitle action={open}>
              {e.cancelled ? 'd4data download stopped' : `d4data ${e.kind === 'clone' ? 'download' : 'update'} failed`}
            </ToastTitle>
            {!e.cancelled && <ToastBody>{e.message}</ToastBody>}
          </Toast>,
          { intent: e.cancelled ? 'info' : 'error', timeout: 15_000 },
        );
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [client, navigate, dispatchToast]);
  return null;
}
