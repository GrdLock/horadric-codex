// The 3D view of one Appearance (lazy chunk: it pulls in three.js). Model parts and textures come from the
// game install through the map's commands; encrypted or missing payloads are said so, never guessed.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Caption1,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Spinner,
  Switch,
  tokens,
  ToggleButton,
} from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { mapModels, mapTextures, type LoadedTexture } from '../../map/api';
import { isEffectPart, ModelScene } from '../../map/modelScene';
import { formatCount } from '../../format';
import { RefChip, type OpenAt } from './RefChip';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '8px', flex: '1 1 auto', minHeight: 0 },
  bar: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
  box: {
    position: 'relative',
    flex: '1 1 auto',
    minHeight: '320px',
    borderRadius: tokens.borderRadiusMedium,
    overflow: 'hidden',
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  canvas: { position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block', touchAction: 'none' },
  muted: { color: tokens.colorNeutralForeground3 },
  chips: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
});

const PROBLEM_TEXT: Record<string, string> = {
  noInstall: 'The model is read from the game install. Set the install for this build in Settings → Map.',
  noJson: "The Appearance file isn't in this export.",
  encrypted: 'The model payload is encrypted in this install, so it can’t be read.',
  missing: 'The install has no payload for this model.',
  notLocal: 'The payload isn’t downloaded in this install.',
  empty: 'The Appearance has no mesh parts.',
};

/** Texture size asked for: big enough for a close look at one model. */
const TEXTURE_MAX = 1024;

export default function ModelView({
  buildId,
  appearance,
  onOpen,
}: {
  buildId: string;
  appearance: number;
  onOpen: (sno: number, at?: OpenAt) => void;
}) {
  const styles = useStyles();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<ModelScene | null>(null);
  const [lod, setLod] = useState(0);
  const [effects, setEffects] = useState(false);
  const [textures, setTextures] = useState<Map<number, LoadedTexture | 'loading'>>(new Map());
  const { data, isLoading, error } = useQuery({
    queryKey: ['model', buildId, appearance],
    queryFn: async () => (await mapModels(buildId, [appearance]))[0] ?? null,
    staleTime: Infinity,
  });
  const model = data ?? null;
  const lods = useMemo(() => [...new Set((model?.parts ?? []).map((p) => p.part.lod))].sort((a, b) => a - b), [model]);
  const shown = useMemo(
    () => (model?.parts ?? []).filter((p) => p.part.lod === lod && (effects || !isEffectPart(p.part.material, p.part.texture))),
    [model, lod, effects],
  );
  const textureSnos = useMemo(
    () => [...new Set((model?.parts ?? []).map((p) => p.part.texture).filter((t): t is number => t !== undefined))],
    [model],
  );

  // the scene lives as long as the canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    const box = boxRef.current;
    if (!canvas || !box || !model || model.problem || model.parts.length === 0) return;
    const scene = new ModelScene(canvas);
    sceneRef.current = scene;
    const size = () => {
      const r = box.getBoundingClientRect();
      scene.setSize(r.width, r.height);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(box);
    return () => {
      ro.disconnect();
      scene.dispose();
      sceneRef.current = null;
    };
  }, [model]);

  // parts of the picked level, then the textures they wait for
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !model) return;
    scene.setModel(model, lod, effects);
    scene.frame();
    const wanted = scene.wantedTextures();
    if (wanted.length === 0) return;
    let alive = true;
    setTextures((t) => new Map([...t, ...wanted.map((s) => [s, 'loading'] as const)]));
    mapTextures(buildId, wanted, TEXTURE_MAX)
      .then((list) => {
        if (!alive) return;
        for (const t of list) if (t.rgba && t.width > 0) scene.setTexture(t.sno, t.rgba.slice(), t.width, t.height);
        setTextures((m) => new Map([...m, ...list.map((t) => [t.sno, t] as const)]));
      })
      .catch(() => {
        if (!alive) return;
        setTextures((m) => {
          const next = new Map(m);
          wanted.forEach((s) => next.delete(s));
          return next;
        });
      });
    return () => {
      alive = false;
    };
  }, [model, lod, effects, buildId]);

  if (isLoading) return <Spinner size="small" label="Reading the model from the install…" />;
  if (error) return <MessageBar intent="error"><MessageBarBody>{String(error)}</MessageBarBody></MessageBar>;
  if (!model) return <Caption1 className={styles.muted}>No model came back.</Caption1>;
  if (model.problem || model.parts.length === 0) {
    const kind = model.problem?.kind ?? 'empty';
    return (
      <MessageBar intent={kind === 'encrypted' ? 'warning' : 'info'}>
        <MessageBarBody>
          {PROBLEM_TEXT[kind] ?? kind}
          {model.problem?.detail ? ` (${model.problem.detail})` : ''}
        </MessageBarBody>
      </MessageBar>
    );
  }
  const vertices = shown.reduce((n, p) => n + p.part.vertices, 0);
  const triangles = shown.reduce((n, p) => n + p.part.indices / 3, 0);
  return (
    <div className={styles.wrap}>
      <div className={styles.bar}>
        {lods.length > 1 && (
          <span className={styles.chips}>
            <Caption1 className={styles.muted}>Detail</Caption1>
            {lods.map((l) => (
              <ToggleButton key={l} size="small" checked={lod === l} onClick={() => setLod(l)}>
                {l === 0 ? 'LOD 0 (near)' : `LOD ${l}`}
              </ToggleButton>
            ))}
          </span>
        )}
        <Switch checked={effects} onChange={(_, d) => setEffects(d.checked)} label="Effect shells" />
        <Button size="small" onClick={() => sceneRef.current?.frame()} data-help="entity-model-reset">
          Reset view
        </Button>
        <Caption1 className={styles.muted}>
          {formatCount(shown.length)} parts · {formatCount(vertices)} vertices · {formatCount(Math.round(triangles))} triangles
        </Caption1>
      </div>
      <div ref={boxRef} className={styles.box}>
        <canvas ref={canvasRef} className={styles.canvas} aria-label="Model" />
      </div>
      {textureSnos.length > 0 && (
        <div className={styles.chips}>
          <Caption1 className={styles.muted}>Textures</Caption1>
          {textureSnos.map((s) => {
            const t = textures.get(s);
            const loaded = t && t !== 'loading' ? t : null;
            return (
              <span key={s} className={styles.chips}>
                <RefChip
                  kind="sno"
                  sno={s}
                  group="Texture"
                  name={loaded?.name ?? null}
                  display={null}
                  status={loaded?.problem?.kind === 'encrypted' ? 'encrypted' : 'ok'}
                  onOpen={onOpen}
                />
                {loaded?.problem && <Caption1 className={styles.muted}>{loaded.problem.kind}</Caption1>}
                {loaded && !loaded.problem && (
                  <Caption1 className={styles.muted}>
                    {loaded.width}×{loaded.height}
                  </Caption1>
                )}
              </span>
            );
          })}
        </div>
      )}
      <Caption1 className={styles.muted}>Drag to orbit, right-drag to pan, wheel to move in.</Caption1>
    </div>
  );
}
