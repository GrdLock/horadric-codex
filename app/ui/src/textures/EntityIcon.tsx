// The icon an entity shows (an atlas frame named by one of its image handles), small, next to its title. Draws
// nothing until the frame is decoded, and nothing at all without an install or when the pixels can't be read.
import { useEffect, useRef } from 'react';
import { makeStyles, tokens, Tooltip } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import type { IconRef } from '../api';
import { textureFrames } from './api';

const useStyles = makeStyles({
  button: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '44px',
    height: '44px',
    padding: '2px',
    flexShrink: 0,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundPressed },
  },
  canvas: { maxWidth: '100%', maxHeight: '100%' },
});

export function EntityIcon({ buildId, icon, onOpen }: { buildId: string; icon: IconRef; onOpen: () => void }) {
  const styles = useStyles();
  const ref = useRef<HTMLCanvasElement>(null);
  const { data } = useQuery({
    queryKey: ['textureFrame', buildId, icon.handle, 80],
    queryFn: async () => (await textureFrames(buildId, [icon.handle], 80))[0] ?? null,
    staleTime: Infinity,
  });
  const ok = Boolean(data?.rgba && data.width > 0 && data.height > 0);
  useEffect(() => {
    const c = ref.current;
    if (!c || !data?.rgba) return;
    c.width = data.width;
    c.height = data.height;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const px = new Uint8ClampedArray(data.rgba.length);
    px.set(data.rgba);
    ctx.putImageData(new ImageData(px, data.width, data.height), 0, 0);
  }, [data]);
  if (!ok) return null;
  return (
    <Tooltip content={`Icon (${icon.path.replace(/^\./, '')}): open it in Textures`} relationship="description">
      <button type="button" className={styles.button} onClick={onOpen} aria-label="Icon">
        <canvas ref={ref} className={styles.canvas} />
      </button>
    </Tooltip>
  );
}
