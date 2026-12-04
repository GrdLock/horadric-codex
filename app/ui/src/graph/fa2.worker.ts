// The ForceAtlas2 worker: one layout job per worker (see fa2.ts). The page terminates it to stop early.
import { runLayoutJob, type LayoutJob, type LayoutUpdate } from './fa2';

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<LayoutJob>) => void) | null;
  postMessage: (message: LayoutUpdate, transfer: Transferable[]) => void;
};

scope.onmessage = (e) => {
  runLayoutJob(e.data, (update) => scope.postMessage(update, [update.xy.buffer]));
};
