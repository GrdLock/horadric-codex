// The 3D view of an area. Loaded lazily (three.js is large, and WebGL doesn't run in tests). The scene itself
// lives in scene3d.ts and is fed by load3d.ts; this component sizes it, passes settings in, turns clicks into
// picks and shows the camera presets, status and loading progress.
import { useEffect, useRef, useState } from 'react';
import { Button, Caption1, makeStyles, MessageBar, MessageBarBody, ProgressBar } from '@fluentui/react-components';
import type { Area } from './api';
import { useBusyTask } from '../busy/Busy';
import { AreaScene, type SceneStats } from './scene3d';
import { loadArea3D, type LoadProgress } from './load3d';
import { pickedFromInstance, pickedFromLabel, pickedGround, type Picked } from './pick';
import type { V3 } from './lod';

export interface Map3DProps {
  buildId: string;
  area: Area;
  /** Tag key → shown. */
  on: Record<string, boolean>;
  labels: boolean;
  helpers: boolean;
  greybox: boolean;
  /** Labels whose name contains this (lowercase) are shown from farther away and highlighted. */
  query: string;
  quality: number;
  drawDistance: number;
  onPick: (picked: Picked | null) => void;
  /** A place to mark with a pin (a "Show on map" link). */
  pin?: V3 | null;
}

const useStyles = makeStyles({
  box: { position: 'relative', flex: '1 1 auto', minHeight: 0, minWidth: 0, overflow: 'hidden', borderRadius: '8px' },
  canvas: { display: 'block', width: '100%', height: '100%', outline: 'none' },
  labels: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, overflow: 'hidden', pointerEvents: 'none' },
  views: { position: 'absolute', top: '10px', left: '10px', display: 'flex', gap: '6px' },
  status: {
    position: 'absolute',
    left: '10px',
    bottom: '10px',
    maxWidth: 'calc(100% - 20px)',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '6px 10px',
    borderRadius: '6px',
    backgroundColor: 'rgba(20, 18, 16, 0.82)',
    color: '#e8e4dc',
  },
  dim: { color: 'rgba(232, 228, 220, 0.7)' },
  error: { position: 'absolute', top: '50px', left: '10px', right: '10px' },
});

const PROBLEM_WORDS: Record<string, string> = {
  encrypted: 'encrypted (drawn as grey boxes)',
  missing: 'missing from the install',
  notLocal: 'not downloaded by the launcher',
  noJson: 'without a JSON file',
  unsupported: 'in a format not read yet',
  corrupt: 'unreadable',
  io: 'unreadable',
  empty: 'empty',
  noInstall: 'without an install',
  error: 'failed to load',
};

export function problemSummary(problems: Record<string, number>): string | null {
  const parts = Object.entries(problems)
    .filter(([kind, n]) => n > 0 && kind !== 'empty')
    .map(([kind, n]) => `${n.toLocaleString()} ${PROBLEM_WORDS[kind] ?? kind}`);
  return parts.length ? `Models not drawn: ${parts.join(' · ')}` : null;
}

export function loadFraction(p: LoadProgress): number | null {
  if (p.phase === 'instances' || p.phase === 'ground' || p.modelsTotal === 0) return null;
  const models = p.models / p.modelsTotal;
  const textures = p.texturesTotal ? p.textures / p.texturesTotal : 0;
  return Math.min(1, models * 0.75 + textures * 0.25);
}

export default function Map3D(props: Map3DProps) {
  const { buildId, area, on, labels, helpers, greybox, query, quality, drawDistance, onPick, pin } = props;
  const styles = useStyles();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const labelRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<AreaScene | null>(null);
  const [progress, setProgress] = useState<LoadProgress | null>(null);
  const [stats, setStats] = useState<SceneStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [background, setBackground] = useState(false);
  const latest = useRef({ drawDistance, onPick, area });
  useEffect(() => {
    latest.current = { drawDistance, onPick, area };
  });

  // one scene per area (and texture quality); everything else is applied to it below
  useEffect(() => {
    const canvas = canvasRef.current;
    const labelRoot = labelRef.current;
    const box = boxRef.current;
    if (!canvas || !labelRoot || !box) return;
    let scene: AreaScene;
    try {
      scene = new AreaScene(canvas, labelRoot, area, latest.current.drawDistance);
    } catch (e) {
      setError(`The 3D view couldn't start WebGL: ${String(e)}`);
      return;
    }
    sceneRef.current = scene;
    let alive = true;
    let statsTimer: ReturnType<typeof setTimeout> | undefined;
    scene.onStats = (s) => {
      clearTimeout(statsTimer);
      statsTimer = setTimeout(() => alive && setStats(s), 250);
    };
    scene.onLabelClick = (i) => latest.current.onPick(pickedFromLabel(latest.current.area, i));
    setProgress(null);
    setStats(null);
    setError(null);
    setBackground(false);
    const size = () => {
      const r = box.getBoundingClientRect();
      scene.setSize(r.width, r.height);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(box);
    loadArea3D(scene, buildId, area, quality, (p) => setProgress(p), () => alive).catch((e: unknown) => {
      if (alive) setError(String(e));
    });

    // a click (not a drag) identifies what's under the pointer
    let down: [number, number] | null = null;
    const onDown = (e: PointerEvent) => {
      down = [e.clientX, e.clientY];
    };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || e.button !== 0) return;
      down = null;
      const r = canvas.getBoundingClientRect();
      const hit = scene.pick(e.clientX - r.left, e.clientY - r.top);
      const a = latest.current.area;
      const inst = scene.instances;
      let picked: Picked | null = null;
      if (hit?.kind === 'instance' && inst) picked = pickedFromInstance(a, inst, hit.batch, hit.index);
      else if (hit?.kind === 'label') picked = pickedFromLabel(a, hit.label);
      else if (hit?.kind === 'ground') picked = pickedGround(a, hit.tile, hit.point);
      latest.current.onPick(picked);
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);

    return () => {
      alive = false;
      clearTimeout(statsTimer);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      scene.dispose();
      sceneRef.current = null;
    };
  }, [buildId, area, quality]);

  useEffect(() => sceneRef.current?.setTagsVisible(on), [on, area, quality]);
  useEffect(() => sceneRef.current?.setHidden(!helpers, !greybox), [helpers, greybox, area, quality]);
  useEffect(() => sceneRef.current?.setLabels(labels, query), [labels, query, area, quality]);
  useEffect(() => sceneRef.current?.setDrawDistance(drawDistance), [drawDistance]);
  const pinKey = pin ? pin.join(',') : '';
  useEffect(() => sceneRef.current?.setPin(pin ?? null), [pinKey, area, quality]); // eslint-disable-line react-hooks/exhaustive-deps

  const loading = progress !== null && progress.phase !== 'done';
  const fraction = progress ? loadFraction(progress) : null;
  const detail = progress
    ? progress.phase === 'models'
      ? `${progress.models.toLocaleString()} of ${progress.modelsTotal.toLocaleString()} models · ${progress.textures.toLocaleString()} of ${progress.texturesTotal.toLocaleString()} textures`
      : progress.phase === 'ground'
        ? 'Ground heights and walkable areas'
        : 'Placements'
    : undefined;
  useBusyTask(
    loading && !background && !error
      ? { title: 'Loading the 3D view', detail, progress: fraction, onHide: () => setBackground(true) }
      : null,
  );
  const problems = progress ? problemSummary(progress.problems) : null;

  return (
    <div ref={boxRef} className={styles.box}>
      <canvas ref={canvasRef} className={styles.canvas} aria-label={`3D view of ${area.title}`} tabIndex={0} />
      <div ref={labelRef} className={styles.labels} />
      <div className={styles.views}>
        {(sceneRef.current?.views ?? []).map((v) => (
          <Button key={v.key} size="small" onClick={() => sceneRef.current?.goTo(v.key)}>
            {v.label}
          </Button>
        ))}
      </div>
      {error && (
        <MessageBar intent="error" className={styles.error}>
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.status}>
        {loading && (
          <>
            <Caption1>Loading: {detail}</Caption1>
            <ProgressBar value={fraction ?? undefined} thickness="medium" />
          </>
        )}
        {stats && (
          <Caption1>
            {stats.instances.toLocaleString()} instances · drawing {stats.near.toLocaleString()} in full detail,{' '}
            {stats.far.toLocaleString()} simplified
          </Caption1>
        )}
        {problems && <Caption1 className={styles.dim}>{problems}</Caption1>}
        <Caption1 className={styles.dim}>
          Drag to orbit, right-drag to pan, scroll to zoom. Click something to identify it.
        </Caption1>
      </div>
    </div>
  );
}
