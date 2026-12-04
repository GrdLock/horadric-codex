// The glyph map tools under the texture viewer: drag over a symbol and type its letter; "Read this texture" writes
// every shape as the letter of its closest sample, or "?". Maps are saved in the app data folder and export or
// import as one file.
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Caption1, Field, Input, makeStyles, Select, Textarea, tokens } from '@fluentui/react-components';
import { DismissRegular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { openUserFile, saveFile } from '../api';
import { HelpButton } from '../help/HelpButton';
import type { LoadedTexture } from '../map/api';
import { glyphsDelete, glyphsExport, glyphsImport, glyphsList, glyphsSave } from './api';
import { makeGlyph, readImage, type GlyphMap, type Reading } from './glyphs';

const useStyles = makeStyles({
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '8px 10px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '6px' },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '4px' },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '2px',
    padding: '0 2px 0 8px',
    borderRadius: tokens.borderRadiusCircular,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    fontFamily: tokens.fontFamilyMonospace,
  },
  muted: { color: tokens.colorNeutralForeground3 },
});

const NEW = '';

export function useGlyphTools({ texture, sno, name }: { texture: LoadedTexture | null; sno: number; name: string }): {
  overlay: ReactNode;
  onPixel: (kind: 'down' | 'move' | 'up', x: number, y: number) => void;
  panel: ReactNode;
} {
  const styles = useStyles();
  const client = useQueryClient();
  const maps = useQuery({ queryKey: ['glyphMaps'], queryFn: glyphsList });
  const [draft, setDraft] = useState<GlyphMap>({ id: NEW, name: 'My symbols', glyphs: [] });
  const [dirty, setDirty] = useState(false);
  const [drag, setDrag] = useState<[number, number, number, number] | null>(null);
  const [pending, setPending] = useState<[number, number, number, number] | null>(null);
  const [letter, setLetter] = useState('');
  const [reading, setReading] = useState<Reading | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const start = useRef<[number, number] | null>(null);

  const refresh = () => client.invalidateQueries({ queryKey: ['glyphMaps'] });
  const pick = (id: string) => {
    const m = maps.data?.find((x) => x.id === id);
    setDraft(m ?? { id: NEW, name: 'My symbols', glyphs: [] });
    setDirty(false);
    setReading(null);
  };
  const onPixel = (kind: 'down' | 'move' | 'up', x: number, y: number) => {
    if (kind === 'down') {
      start.current = [x, y];
      setDrag([x, y, x, y]);
      setPending(null);
    } else if (start.current) {
      const [x0, y0] = start.current;
      const r: [number, number, number, number] = [Math.min(x0, x), Math.min(y0, y), Math.max(x0, x), Math.max(y0, y)];
      setDrag(r);
      if (kind === 'up') {
        start.current = null;
        setDrag(null);
        if (r[2] - r[0] >= 2 && r[3] - r[1] >= 2) setPending(r);
      }
    }
  };
  const add = () => {
    if (!pending || !texture?.rgba || !letter) return;
    const rect: [number, number, number, number] = [
      Math.floor(pending[0]),
      Math.floor(pending[1]),
      Math.max(1, Math.ceil(pending[2] - pending[0])),
      Math.max(1, Math.ceil(pending[3] - pending[1])),
    ];
    const g = makeGlyph(texture.rgba, texture.width, texture.height, rect, letter, { sno, name, rect });
    setDraft((d) => ({ ...d, glyphs: [...d.glyphs, g] }));
    setDirty(true);
    setPending(null);
    setLetter('');
  };
  const save = async () => {
    try {
      const saved = await glyphsSave(draft);
      setDraft(saved);
      setDirty(false);
      await refresh();
      setNote(`Saved “${saved.name}”.`);
    } catch (e) {
      setNote(String(e));
    }
  };
  const exportMap = async () => {
    try {
      const text = await glyphsExport(draft);
      const where = await saveFile(new TextEncoder().encode(text), `${draft.name.replace(/[^\w .-]+/g, '_') || 'glyphs'}.glyphs.json`, 'json');
      if (where) setNote(`Saved to ${where}.`);
    } catch (e) {
      setNote(String(e));
    }
  };
  const importMap = async () => {
    try {
      const f = await openUserFile('json');
      if (!f) return;
      const m = await glyphsImport(f.text);
      await refresh();
      setDraft(m);
      setDirty(false);
      setNote(`Added “${m.name}” (${m.glyphs.length} glyphs).`);
    } catch (e) {
      setNote(String(e));
    }
  };
  const remove = async () => {
    if (!draft.id) return;
    await glyphsDelete(draft.id);
    await refresh();
    pick(NEW);
  };
  const read = () => {
    if (!texture?.rgba) return;
    setReading(readImage(texture.rgba, texture.width, texture.height, draft.glyphs));
  };
  const letters = useMemo(() => {
    const by = new Map<string, number>();
    for (const g of draft.glyphs) by.set(g.letter, (by.get(g.letter) ?? 0) + 1);
    return [...by];
  }, [draft.glyphs]);
  const removeLetter = (l: string) => {
    setDraft((d) => ({ ...d, glyphs: d.glyphs.filter((g) => g.letter !== l) }));
    setDirty(true);
  };

  const box = drag ?? pending;
  const stroke = Math.max(1, (texture?.width ?? 256) / 300);
  const overlay = (
    <>
      {box && (
        <rect
          x={box[0]}
          y={box[1]}
          width={box[2] - box[0]}
          height={box[3] - box[1]}
          fill="rgba(96, 205, 255, 0.15)"
          stroke="#60cdff"
          strokeWidth={stroke}
          strokeDasharray={`${stroke * 3} ${stroke * 2}`}
        />
      )}
      {reading?.shapes.map((s, i) => (
        <g key={i}>
          <rect
            x={s.box[0]}
            y={s.box[1]}
            width={s.box[2] - s.box[0]}
            height={s.box[3] - s.box[1]}
            fill="none"
            stroke={s.letter === '?' ? '#ff6b6b' : '#7bd389'}
            strokeWidth={stroke}
          />
          <text
            x={s.box[0]}
            y={s.box[1] - stroke}
            fontSize={Math.max(8, (s.box[3] - s.box[1]) * 0.6)}
            fill={s.letter === '?' ? '#ff6b6b' : '#7bd389'}
            stroke="#000"
            strokeWidth={stroke / 2}
            paintOrder="stroke"
          >
            {s.letter}
          </text>
        </g>
      ))}
    </>
  );

  const unknown = reading ? reading.shapes.filter((s) => s.letter === '?').length : 0;
  const panel = (
    <section className={styles.panel} aria-label="Glyph map" data-help="glyph-map">
      <div className={styles.row}>
        <Field label="Glyph map" size="small">
          <Select size="small" value={draft.id} onChange={(_, d) => pick(d.value)}>
            <option value={NEW}>New map</option>
            {maps.data?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.glyphs.length})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Name" size="small">
          <Input size="small" value={draft.name} onChange={(_, d) => (setDraft({ ...draft, name: d.value }), setDirty(true))} />
        </Field>
        <Button size="small" appearance={dirty ? 'primary' : 'secondary'} disabled={draft.glyphs.length === 0} onClick={() => void save()}>
          Save
        </Button>
        <Button size="small" disabled={draft.glyphs.length === 0} onClick={() => void exportMap()}>
          Export…
        </Button>
        <Button size="small" onClick={() => void importMap()}>
          Import…
        </Button>
        {draft.id && (
          <Button size="small" appearance="subtle" onClick={() => void remove()}>
            Delete
          </Button>
        )}
        <HelpButton topic="textures.symbols" size="small" />
      </div>
      {pending ? (
        <div className={styles.row}>
          <Field label="Letter for the marked symbol" size="small">
            <Input
              size="small"
              value={letter}
              autoFocus
              maxLength={8}
              onChange={(_, d) => setLetter(d.value)}
              onKeyDown={(e) => e.key === 'Enter' && add()}
            />
          </Field>
          <Button size="small" appearance="primary" disabled={!letter} onClick={add}>
            Add
          </Button>
          <Button size="small" onClick={() => setPending(null)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Caption1 className={styles.muted}>Drag over one symbol on the image, then type the letter it stands for.</Caption1>
      )}
      {letters.length > 0 && (
        <div className={styles.chips}>
          {letters.map(([l, n]) => (
            <span key={l} className={styles.chip}>
              {l}
              {n > 1 && <Caption1>×{n}</Caption1>}
              <Button size="small" appearance="transparent" icon={<DismissRegular />} aria-label={`Remove ${l}`} onClick={() => removeLetter(l)} />
            </span>
          ))}
        </div>
      )}
      <div className={styles.row}>
        <Button size="small" disabled={!texture?.rgba || draft.glyphs.length === 0} onClick={read}>
          Read this texture
        </Button>
        {reading && (
          <>
            <Caption1>
              {reading.shapes.length} shapes, {unknown} unknown
            </Caption1>
            <Button size="small" appearance="subtle" onClick={() => setReading(null)}>
              Clear
            </Button>
          </>
        )}
      </div>
      {reading && (
        <Textarea
          readOnly
          aria-label="Reading"
          value={reading.text}
          resize="vertical"
          textarea={{ style: { fontFamily: tokens.fontFamilyMonospace } }}
        />
      )}
      {note && <Caption1 className={styles.muted}>{note}</Caption1>}
    </section>
  );
  return { overlay, onPixel, panel };
}
