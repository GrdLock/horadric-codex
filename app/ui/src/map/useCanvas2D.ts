// A pannable, zoomable 2D canvas: keeps the canvas sized to its box (in device pixels), fits the view to
// some bounds, and reports hover and clicks (a drag under 4 px counts as a click). Drawing is done by the
// caller's `draw`, scheduled with requestAnimationFrame.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fitView, panBy, zoomAt, type Bounds, type View } from './view2d';

export interface PointerInfo {
  /** Device pixels within the canvas. */
  X: number;
  Y: number;
  /** CSS pixels within the canvas (for placing a tooltip). */
  cssX: number;
  cssY: number;
  shift: boolean;
}

interface Options {
  bounds: Bounds;
  /** Called with the 2D context (device pixels) and the current view. */
  draw: (ctx: CanvasRenderingContext2D, view: View, width: number, height: number) => void;
  onHover?: (p: PointerInfo | null, view: View) => void;
  onClick?: (p: PointerInfo, view: View) => void;
  /** A key that, when it changes, fits the view to `bounds` again. */
  fitKey: string;
  /** The game's 45° orientation (refits when it changes). */
  rot?: boolean;
}

export function useCanvas2D({ bounds, draw, onHover, onClick, fitKey, rot = false }: Options) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<View | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0, dpr: 1 });
  const frame = useRef(0);
  const drawRef = useRef(draw);
  const hoverRef = useRef(onHover);
  const clickRef = useRef(onClick);
  useEffect(() => {
    drawRef.current = draw;
    hoverRef.current = onHover;
    clickRef.current = onClick;
  });

  const redraw = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const c = canvasRef.current;
      const v = viewRef.current;
      const ctx = c?.getContext('2d');
      if (!c || !v || !ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      drawRef.current(ctx, v, c.width, c.height);
    });
  }, []);

  // keep the canvas sized to its box
  useLayoutEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const measure = () => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      setSize((old) =>
        old.w === Math.round(r.width * dpr) && old.h === Math.round(r.height * dpr) && old.dpr === dpr
          ? old
          : { w: Math.round(r.width * dpr), h: Math.round(r.height * dpr), dpr },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(c);
    return () => ro.disconnect();
  }, []);

  // fit when the content changes; keep the centre when only the size changes
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || size.w === 0 || size.h === 0) return;
    const resized = c.width !== size.w || c.height !== size.h;
    const old = viewRef.current;
    const oldW = c.width;
    const oldH = c.height;
    c.width = size.w;
    c.height = size.h;
    const key = `${fitKey}|${rot ? 'rot' : 'raw'}`;
    if (fitted.current !== key || !old) {
      viewRef.current = fitView(bounds, size.w, size.h, 0, 0.94, rot);
      fitted.current = key;
    } else if (resized) {
      viewRef.current = panBy(old, (size.w - oldW) / 2, (size.h - oldH) / 2);
    }
    redraw();
    // bounds are covered by fitKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, fitKey, rot, redraw]);

  // pointer handling
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    let down: { x: number; y: number; moved: boolean } | null = null;
    const info = (e: MouseEvent): PointerInfo => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const cssX = e.clientX - r.left;
      const cssY = e.clientY - r.top;
      return { X: cssX * dpr, Y: cssY * dpr, cssX, cssY, shift: e.shiftKey };
    };
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY, moved: false };
      c.style.cursor = 'grabbing';
    };
    const onMove = (e: MouseEvent) => {
      const v = viewRef.current;
      if (!v) return;
      if (down) {
        const dx = e.clientX - down.x;
        const dy = e.clientY - down.y;
        if (down.moved || Math.abs(dx) + Math.abs(dy) > 4) {
          down.moved = true;
          const dpr = window.devicePixelRatio || 1;
          viewRef.current = panBy(v, dx * dpr, dy * dpr);
          down.x = e.clientX;
          down.y = e.clientY;
          redraw();
          hoverRef.current?.(null, viewRef.current);
          return;
        }
      }
      if (e.target === c) hoverRef.current?.(info(e), v);
    };
    const onUp = (e: MouseEvent) => {
      if (!down) return;
      const wasClick = !down.moved;
      down = null;
      c.style.cursor = '';
      const v = viewRef.current;
      if (wasClick && v && e.target === c) clickRef.current?.(info(e), v);
    };
    const onLeave = () => {
      if (!down && viewRef.current) hoverRef.current?.(null, viewRef.current);
    };
    const onWheel = (e: WheelEvent) => {
      const v = viewRef.current;
      if (!v) return;
      e.preventDefault();
      const p = info(e);
      viewRef.current = zoomAt(v, p.X, p.Y, Math.exp(-e.deltaY * 0.0015));
      redraw();
      hoverRef.current?.(p, viewRef.current);
    };
    c.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    c.addEventListener('mouseleave', onLeave);
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      c.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      c.removeEventListener('mouseleave', onLeave);
      c.removeEventListener('wheel', onWheel);
    };
  }, [redraw]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  /** Moves the view (e.g. to frame a point) and redraws. */
  const setView = useCallback(
    (f: (v: View, width: number, height: number) => View) => {
      const c = canvasRef.current;
      if (!c || !viewRef.current) return;
      viewRef.current = f(viewRef.current, c.width, c.height);
      redraw();
    },
    [redraw],
  );

  return { canvasRef, redraw, setView, viewRef, dpr: size.dpr };
}
