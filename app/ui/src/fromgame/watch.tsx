// Following a "Build JSON from your install" run outside its dialog: the running job for the Home page, and a toast with
// the result when the dialog isn't open (the run keeps going while the user is on another page).
import { useEffect, useState } from 'react';
import { Link, Toast, ToastBody, ToastTitle, useToastController } from '@fluentui/react-components';
import { useNavigate } from '@tanstack/react-router';
import { APP_TOASTER } from '../shell/toast';
import { fromgameJob, onFromGameEvent, type JobState } from './api';
import { fromGameDialogOpen } from './FromGameDialog';

/** The run that's going now, if any. */
export function useFromGameJob(): JobState | null {
  const [job, setJob] = useState<JobState | null>(null);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void fromgameJob().then((j) => {
      if (!disposed) setJob(j);
    });
    void onFromGameEvent((e) => {
      if (e.type === 'progress') setJob({ folder: e.folder, progress: e.progress });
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

/** Mounted once in the Shell: reports the result of a run if its dialog isn't open. */
export function FromGameWatcher() {
  const navigate = useNavigate();
  const { dispatchToast } = useToastController(APP_TOASTER);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onFromGameEvent((e) => {
      if (e.type === 'progress' || fromGameDialogOpen()) return;
      const open = <Link onClick={() => void navigate({ to: '/' })}>Home</Link>;
      if (e.type === 'done') {
        dispatchToast(
          <Toast>
            <ToastTitle action={open}>JSON from your install is ready</ToastTitle>
            <ToastBody>
              {e.summary.version}: {e.summary.files.toLocaleString('en-US')} files in {e.summary.out}
            </ToastBody>
          </Toast>,
          { intent: 'success', timeout: 10_000 },
        );
      } else {
        dispatchToast(
          <Toast>
            <ToastTitle action={open}>{e.cancelled ? 'Building JSON stopped' : 'Building JSON failed'}</ToastTitle>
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
  }, [navigate, dispatchToast]);
  return null;
}
