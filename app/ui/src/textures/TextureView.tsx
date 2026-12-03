// A decoded texture on a checkerboard, zoomable (fit or a fixed scale, pixels kept sharp when enlarged), with an
// optional channel view and the atlas frames drawn over it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { makeStyles, tokens } from '@fluentui/react-components';
import type { LoadedTexture } from '../map/api';
import { viewChannels, type ChannelView, type FrameInfo } from './api';

const useStyles = makeStyles({
  scroll: {
    position: 'relative',
    overflow: 'auto',
    flex: '1 1 auto',
    minHeight: 0,
    borderRadius: tokens.borderRadiusMedium,
  },
  stage: { position: 'relative', margin: '0 auto' },
  checker: {
    backgroundColor: '#3a3a3a',
    backgroundImage:
      'linear-gradient(45deg, #555 25%, transparent 25%), linear-gradient(-45deg, #555 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #555 75%), linear-gradient(-45deg, transparent 75%, #555 75%)',
    backgroundSize: '16px 16px',
    backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
  },
  canvas: { display: 'block', width: '100%', height: '100%' },
  sharp: { imageRendering: 'pixelated' },
  overlay: { position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' },
  frame: { fill: 'transparent', stroke: 'rgba(255, 214, 102, 0.75)', cursor: 'pointer' },
  frameHover: { fill: 'rgba(255, 214, 102, 0.18)', stroke: '#ffd666' },
  frameSelected: { fill: 'rgba(96, 205, 255, 0.2)', stroke: '#60cdff' },
});

export type Zoom = 'fit' | number;

export function TextureView({
  texture,
  channels,
  zoom,
  frames,
  selectedFrame,
  onFrame,
  canvasRef,
}: {
  texture: LoadedTexture;
  channels: ChannelView;
  zoom: Zoom;
  /** Frames to outline, or none. */
  frames: FrameInfo[];
  selectedFrame: number | null;
  onFrame: (index: number) => void;
  /** Receives the full-size canvas (for cropping frames out of it). */
  canvasRef?: (canvas: HTMLCanvasElement | null) => void;
}) {
  const styles = useStyles();
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<number | null>(null);
  const canvasRefProp = useRef(canvasRef);
  canvasRefProp.current = canvasRef;
  const setCanvas = useCallback((c: HTMLCanvasElement | null) => {
    canvas.current = c;
    canvasRefProp.current?.(c);
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { width, height, rgba } = texture;
  useEffect(() => {
    const c = canvas.current;
    if (!c || !rgba || width === 0 || height === 0) return;
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(new ImageData(viewChannels(rgba, channels), width, height), 0, 0);
  }, [rgba, width, height, channels]);

  const scale =
    zoom === 'fit'
      ? Math.max(0.01, Math.min(1, (box.w - 16) / Math.max(1, width), (box.h - 16) / Math.max(1, height)))
      : zoom;
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));

  return (
    <div ref={scrollRef} className={styles.scroll}>
      <div
        className={`${styles.stage} ${styles.checker}`}
        style={{ width: w, height: h, marginTop: zoom === 'fit' ? Math.max(0, (box.h - h) / 2) : 8 }}
      >
        <canvas
          ref={setCanvas}
          className={`${styles.canvas} ${scale >= 1 ? styles.sharp : ''}`}
          aria-label={`${texture.name}, ${width} by ${height} pixels`}
        />
        {frames.length > 0 && (
          <svg className={styles.overlay} viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="Atlas frames">
            {frames.map((f) => {
              const [u0, v0, u1, v1] = f.uv;
              const cls =
                f.index === selectedFrame ? styles.frameSelected : f.index === hover ? styles.frameHover : undefined;
              return (
                <rect
                  key={f.index}
                  className={`${styles.frame} ${cls ?? ''}`}
                  x={Math.min(u0, u1)}
                  y={Math.min(v0, v1)}
                  width={Math.abs(u1 - u0)}
                  height={Math.abs(v1 - v0)}
                  vectorEffect="non-scaling-stroke"
                  strokeWidth={f.index === selectedFrame ? 2 : 1}
                  onMouseEnter={() => setHover(f.index)}
                  onMouseLeave={() => setHover((x) => (x === f.index ? null : x))}
                  onClick={() => onFrame(f.index)}
                >
                  <title>{`Frame ${f.index} · handle ${f.handle}`}</title>
                </rect>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
}

/** A frame cut out of a full-size canvas, scaled up with sharp pixels to fit `size`. */
export function FrameCrop({
  source,
  rect,
  size,
  version,
}: {
  source: HTMLCanvasElement | null;
  rect: [number, number, number, number];
  size: number;
  /** Changes whenever the source is redrawn. */
  version: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [x, y, w, h] = rect;
  useEffect(() => {
    const c = ref.current;
    if (!c || !source) return;
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(source, x, y, w, h, 0, 0, w, h);
  }, [source, x, y, w, h, version]);
  const fit = Math.min(size / w, size / h);
  const k = fit >= 1 ? Math.floor(fit) : fit;
  return (
    <canvas
      ref={ref}
      style={{ width: Math.round(w * k), height: Math.round(h * k), imageRendering: 'pixelated' }}
      aria-label="Frame"
    />
  );
}
