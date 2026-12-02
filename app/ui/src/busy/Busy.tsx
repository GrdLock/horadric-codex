// "Busy" tasks: work the user has to wait for before a page can be used (pairing two builds, reading a
// huge file, the first index of the only build). A page registers a task with `useBusyTask`; the shell's
// `BusyHost` shows the newest one over the content area, with the LoadingLogo and the live activity log.
//
// Short work never flashes the overlay: it appears only after DELAY_MS and, once up, stays MIN_MS.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { BusyOverlay } from './BusyOverlay';

export const DELAY_MS = 300;
export const MIN_MS = 700;
export const FADE_MS = 220;

export interface BusyTask {
  title: string;
  detail?: string;
  /** 0..1 when the share done is known; otherwise the bar runs without an end. */
  progress?: number | null;
  onCancel?: () => void;
  /** Lets the user put the work in the background and use the page anyway. */
  onHide?: () => void;
}

export interface BusyEntry extends BusyTask {
  id: string;
  /** When the task was registered (ms since the epoch). */
  since: number;
}

type Setter = (id: string, task: BusyTask | null) => void;

const SetterContext = createContext<Setter | null>(null);
const ActiveContext = createContext<BusyEntry | null>(null);

export function BusyProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<BusyEntry[]>([]);
  const set = useCallback<Setter>((id, task) => {
    setEntries((prev) => {
      const i = prev.findIndex((e) => e.id === id);
      if (!task) return i < 0 ? prev : prev.filter((e) => e.id !== id);
      if (i < 0) return [...prev, { ...task, id, since: Date.now() }];
      const next = prev.slice();
      next[i] = { ...task, id, since: prev[i].since };
      return next;
    });
  }, []);
  const active = entries.length > 0 ? entries[entries.length - 1] : null;
  return (
    <SetterContext.Provider value={set}>
      <ActiveContext.Provider value={active}>{children}</ActiveContext.Provider>
    </SetterContext.Provider>
  );
}

/** Shows `task` over the content area while it is not null (no-op outside a BusyProvider). */
export function useBusyTask(task: BusyTask | null) {
  const set = useContext(SetterContext);
  const id = useId();
  const callbacks = useRef({ cancel: task?.onCancel, hide: task?.onHide });
  useEffect(() => {
    callbacks.current = { cancel: task?.onCancel, hide: task?.onHide };
  });
  // Re-register only when what the overlay shows changes, not on every render.
  const key = task
    ? JSON.stringify([task.title, task.detail ?? null, task.progress ?? null, Boolean(task.onCancel), Boolean(task.onHide)])
    : null;
  const stable = useMemo<BusyTask | null>(() => {
    if (key === null) return null;
    const [title, detail, progress, cancel, hide] = JSON.parse(key) as [string, string | null, number | null, boolean, boolean];
    return {
      title,
      detail: detail ?? undefined,
      progress,
      onCancel: cancel ? () => callbacks.current.cancel?.() : undefined,
      onHide: hide ? () => callbacks.current.hide?.() : undefined,
    };
  }, [key]);
  useEffect(() => {
    set?.(id, stable);
  }, [set, id, stable]);
  useEffect(() => () => set?.(id, null), [set, id]);
}

/** Renders the newest busy task over its positioned parent, with the delay and minimum time applied. */
export function BusyHost({ onShownChange }: { onShownChange?: (shown: boolean) => void }) {
  const active = useContext(ActiveContext);
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const mountedRef = useRef(false);
  const shownAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const last = useRef<BusyEntry | null>(null);
  const isActive = active !== null;

  useEffect(() => {
    if (active) last.current = active;
  }, [active]);

  useEffect(() => {
    clearTimeout(timer.current);
    if (isActive) {
      if (mountedRef.current) {
        setVisible(true);
        return;
      }
      timer.current = setTimeout(() => {
        mountedRef.current = true;
        shownAt.current = Date.now();
        setMounted(true);
        requestAnimationFrame(() => setVisible(true));
      }, DELAY_MS);
    } else if (mountedRef.current) {
      timer.current = setTimeout(
        () => {
          setVisible(false);
          timer.current = setTimeout(() => {
            mountedRef.current = false;
            setMounted(false);
          }, FADE_MS);
        },
        Math.max(0, shownAt.current + MIN_MS - Date.now()),
      );
    }
  }, [isActive]);

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => onShownChange?.(mounted), [mounted, onShownChange]);

  const task = active ?? last.current;
  if (!mounted || !task) return null;
  return <BusyOverlay task={task} visible={visible} />;
}
