// An "Undo" toast for delete buttons that act at once (watch lists, notebook blocks, saved layouts, enum names).

import { useCallback } from 'react';
import { Link, Toast, ToastBody, ToastTitle, useToastController } from '@fluentui/react-components';
import { APP_TOASTER } from './toast';

/** Returns `undoable(title, undo)`: shows a toast with an Undo link that runs `undo` once. */
export function useUndoToast() {
  const { dispatchToast, dismissToast } = useToastController(APP_TOASTER);
  return useCallback(
    (title: string, undo: () => void | Promise<void>) => {
      const toastId = `undo-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      let done = false;
      const run = async () => {
        if (done) return;
        done = true;
        dismissToast(toastId);
        try {
          await undo();
        } catch (e) {
          dispatchToast(
            <Toast>
              <ToastTitle>Couldn’t undo</ToastTitle>
              <ToastBody>{e instanceof Error ? e.message : String(e)}</ToastBody>
            </Toast>,
            { intent: 'error', timeout: 8000 },
          );
        }
      };
      dispatchToast(
        <Toast>
          <ToastTitle action={<Link onClick={() => void run()}>Undo</Link>}>{title}</ToastTitle>
        </Toast>,
        { toastId, intent: 'info', timeout: 8000 },
      );
    },
    [dispatchToast, dismissToast],
  );
}
