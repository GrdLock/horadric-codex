// Your pins: layers of your own rows (a place name, a file name or coordinates, plus any columns) drawn on the map.
// New layers come from pasted rows or a CSV / TSV file, with a review step for rows that didn't match one spot.
import { useMemo, useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  makeStyles,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Select,
  Spinner,
  Subtitle2,
  Textarea,
  tokens,
} from '@fluentui/react-components';
import {
  AddRegular,
  ArrowDownloadRegular,
  ArrowUploadRegular,
  DeleteRegular,
  DismissRegular,
  DocumentRegular,
  LocationRippleRegular,
  MapRegular,
  MoreHorizontalRegular,
  SettingsRegular,
} from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  openUserFile,
  pinsDelete,
  pinsExport,
  pinsImport,
  pinsList,
  pinsMatch,
  pinsSave,
  saveFile,
  type PinLayer,
  type PinRowMatch,
  type PinSpot,
} from '../api';
import { HelpButton } from '../help/HelpButton';
import { colourKey, guessKeyColumn, layerWorlds, parseTable, PIN_PALETTE, spotText, type Table } from './pins';

const useStyles = makeStyles({
  section: { display: 'flex', flexDirection: 'column', gap: '4px' },
  head: { display: 'flex', alignItems: 'center', gap: '4px' },
  grow: { flex: '1 1 auto', minWidth: 0 },
  row: { display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 },
  dot: { width: '10px', height: '10px', borderRadius: '50%', flex: '0 0 auto', border: '1px solid #111' },
  muted: { color: tokens.colorNeutralForeground3 },
  buttons: { display: 'flex', flexWrap: 'wrap', gap: '4px' },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '8px 10px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  values: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 10px', fontSize: tokens.fontSizeBase200 },
  key: { color: tokens.colorNeutralForeground3 },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: tokens.fontSizeBase200 },
  cell: { padding: '3px 6px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, verticalAlign: 'middle' },
  options: { display: 'flex', flexWrap: 'wrap', gap: '8px' },
  legend: { display: 'flex', flexWrap: 'wrap', gap: '2px 10px' },
});

export function usePinLayers() {
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['pins'], queryFn: pinsList, staleTime: Infinity });
  const refresh = () => client.invalidateQueries({ queryKey: ['pins'] });
  return { layers: q.data ?? [], error: q.error, refresh };
}

/** Colour / label / connect by column. */
function ColumnOptions({ layer, onChange }: { layer: PinLayer; onChange: (l: PinLayer) => void }) {
  const styles = useStyles();
  const pick = (label: string, value: number | null | undefined, set: (v: number | null) => void) => (
    <Field label={label} size="small">
      <Select size="small" value={value == null ? '' : String(value)} onChange={(_, d) => set(d.value === '' ? null : Number(d.value))}>
        <option value="">None</option>
        {layer.columns.map((c, k) => (
          <option key={k} value={k}>
            {c}
          </option>
        ))}
      </Select>
    </Field>
  );
  return (
    <div className={styles.options}>
      {pick('Colour pins by', layer.colorBy, (v) => onChange({ ...layer, colorBy: v }))}
      {pick('Label pins by', layer.labelBy, (v) => onChange({ ...layer, labelBy: v }))}
      {pick('Connect pins in the order of', layer.connectBy, (v) => onChange({ ...layer, connectBy: v }))}
    </div>
  );
}

const STATUS: Record<PinRowMatch['status'], { text: string; color: 'success' | 'warning' | 'danger' }> = {
  matched: { text: 'Matched', color: 'success' },
  ambiguous: { text: 'Pick one', color: 'warning' },
  unmatched: { text: 'No match', color: 'danger' },
};

/** New layer: paste or open a table, pick the column with the places, review the matches, save. */
export function NewPinLayerDialog({ buildId, world, onClose }: { buildId: string; world?: number; onClose: () => void }) {
  const styles = useStyles();
  const { refresh } = usePinLayers();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [table, setTable] = useState<Table | null>(null);
  const [keyColumn, setKeyColumn] = useState(0);
  const [options, setOptions] = useState<Pick<PinLayer, 'colorBy' | 'labelBy' | 'connectBy'>>({});
  const [matches, setMatches] = useState<PinRowMatch[] | null>(null);
  /** row → chosen candidate (-1 = leave off the map). */
  const [choice, setChoice] = useState<Record<number, number>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const runMatch = async (t: Table, key: number) => {
    setBusy(true);
    setProblem(null);
    try {
      const m = await pinsMatch(
        buildId,
        t.rows.map((r) => r[key] ?? ''),
        world,
      );
      setMatches(m);
      setChoice({});
    } catch (e) {
      setProblem(String(e));
    } finally {
      setBusy(false);
    }
  };
  const next = () => {
    const t = parseTable(text);
    if (t.columns.length === 0 || t.rows.length === 0) {
      setProblem('Paste a header row and at least one row (comma, semicolon or tab separated).');
      return;
    }
    const key = guessKeyColumn(t);
    setTable(t);
    setKeyColumn(key);
    setOptions({ labelBy: key });
    void runMatch(t, key);
  };
  const open = async () => {
    try {
      const f = await openUserFile('table');
      if (!f) return;
      setText(f.text);
      if (!name) setName(f.name.replace(/\.[^.]+$/, ''));
    } catch (e) {
      setProblem(String(e));
    }
  };
  const spotOf = (m: PinRowMatch): PinSpot | null => {
    const c = choice[m.row] ?? (m.candidates.length ? 0 : -1);
    return c >= 0 ? (m.candidates[c] ?? null) : null;
  };
  const save = async () => {
    if (!table || !matches) return;
    setBusy(true);
    try {
      await pinsSave({
        id: '',
        name: name.trim() || 'My pins',
        on: true,
        columns: table.columns,
        keyColumn,
        pins: table.rows.map((values, i) => ({ values, spot: matches[i] ? spotOf(matches[i]) : null })),
        ...options,
      });
      await refresh();
      onClose();
    } catch (e) {
      setProblem(String(e));
      setBusy(false);
    }
  };
  const counts = matches
    ? {
        matched: matches.filter((m) => m.status === 'matched').length,
        ambiguous: matches.filter((m) => m.status === 'ambiguous').length,
        unmatched: matches.filter((m) => m.status === 'unmatched').length,
        placed: matches.filter((m) => spotOf(m)).length,
      }
    : null;
  const draft: PinLayer | null = table
    ? { id: '', name, on: true, columns: table.columns, keyColumn, pins: [], ...options }
    : null;

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: '960px', width: '92vw' }}>
        <DialogBody>
          <DialogTitle action={<HelpButton topic="map.pins" size="small" />}>New pin layer</DialogTitle>
          <DialogContent style={{ maxHeight: '70vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <Field label="Layer name" size="small">
              <Input size="small" value={name} onChange={(_, d) => setName(d.value)} placeholder="My pins" />
            </Field>
            {!table ? (
              <>
                <Body1>
                  Paste rows with a header line, or open a CSV or TSV file. One column names the spot: a stronghold, waypoint,
                  place or actor by its in-game name, a file (an SNO or Group/Name), or coordinates such as “120, -45”
                  (placed in the world that is open).
                </Body1>
                <Textarea
                  aria-label="Rows to pin"
                  resize="vertical"
                  rows={10}
                  value={text}
                  onChange={(_, d) => setText(d.value)}
                  placeholder={'Place,Notes\nTest Keep,start here\n120, -45,the odd rock'}
                  textarea={{ style: { fontFamily: tokens.fontFamilyMonospace } }}
                />
                <div className={styles.buttons}>
                  <Button icon={<ArrowUploadRegular />} onClick={() => void open()}>
                    Open a file
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className={styles.options}>
                  <Field label="The column that names the spot" size="small">
                    <Select
                      size="small"
                      value={String(keyColumn)}
                      onChange={(_, d) => {
                        const k = Number(d.value);
                        setKeyColumn(k);
                        void runMatch(table, k);
                      }}
                    >
                      {table.columns.map((c, k) => (
                        <option key={k} value={k}>
                          {c}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                {draft && <ColumnOptions layer={draft} onChange={(l) => setOptions({ colorBy: l.colorBy, labelBy: l.labelBy, connectBy: l.connectBy })} />}
                {busy && <Spinner size="small" label="Matching the rows…" />}
                {counts && (
                  <Caption1>
                    {counts.matched} matched · {counts.ambiguous} to pick · {counts.unmatched} without a match ·{' '}
                    {counts.placed} of {table.rows.length} will be on the map
                    {table.dropped > 0 && ` · ${table.dropped} rows past ${table.rows.length} left out`}
                  </Caption1>
                )}
                {matches && (
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th className={styles.cell}>Row</th>
                        <th className={styles.cell}>{table.columns[keyColumn]}</th>
                        <th className={styles.cell}>Status</th>
                        <th className={styles.cell}>Spot</th>
                      </tr>
                    </thead>
                    <tbody>
                      {matches.map((m) => (
                        <tr key={m.row}>
                          <td className={styles.cell}>{m.row + 1}</td>
                          <td className={styles.cell}>{m.query || <i>(empty)</i>}</td>
                          <td className={styles.cell}>
                            <Badge appearance="tint" color={STATUS[m.status].color}>
                              {STATUS[m.status].text}
                            </Badge>
                          </td>
                          <td className={styles.cell}>
                            {m.candidates.length === 0 ? (
                              <Caption1 className={styles.muted}>Kept in the layer, not on the map</Caption1>
                            ) : m.candidates.length === 1 && m.status === 'matched' ? (
                              <Caption1>{spotText(m.candidates[0])}</Caption1>
                            ) : (
                              <Select
                                size="small"
                                aria-label={`Spot for row ${m.row + 1}`}
                                value={String(choice[m.row] ?? 0)}
                                onChange={(_, d) => setChoice((c) => ({ ...c, [m.row]: Number(d.value) }))}
                              >
                                {m.candidates.map((c, k) => (
                                  <option key={k} value={k}>
                                    {spotText(c)}
                                  </option>
                                ))}
                                <option value={-1}>Leave off the map</option>
                              </Select>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
            {problem && <Caption1 style={{ color: tokens.colorPaletteRedForeground1 }}>{problem}</Caption1>}
          </DialogContent>
          <DialogActions>
            {table && (
              <Button appearance="subtle" onClick={() => (setTable(null), setMatches(null))}>
                Back
              </Button>
            )}
            <Button onClick={onClose}>Cancel</Button>
            {!table ? (
              <Button appearance="primary" disabled={!text.trim()} onClick={next}>
                Next
              </Button>
            ) : (
              <Button appearance="primary" disabled={busy || !matches} onClick={() => void save()}>
                Save layer
              </Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** A layer's name and column options; "Match again" retries the rows that have no spot yet. */
function LayerSettingsDialog({ buildId, world, layer, onClose }: { buildId: string; world?: number; layer: PinLayer; onClose: () => void }) {
  const styles = useStyles();
  const { refresh } = usePinLayers();
  const [draft, setDraft] = useState(layer);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = draft.pins.flatMap((p, i) => (p.spot ? [] : [i]));
  const rematch = async () => {
    setBusy(true);
    try {
      const m = await pinsMatch(
        buildId,
        missing.map((i) => draft.pins[i].values[draft.keyColumn] ?? ''),
        world,
      );
      const pins = [...draft.pins];
      let found = 0;
      m.forEach((r, k) => {
        if (r.status === 'matched') {
          pins[missing[k]] = { ...pins[missing[k]], spot: r.candidates[0] };
          found++;
        }
      });
      setDraft({ ...draft, pins });
      setNote(`${found} of ${missing.length} rows found one spot this time${found < missing.length ? '; the rest stay off the map' : ''}.`);
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    try {
      await pinsSave(draft);
      await refresh();
      onClose();
    } catch (e) {
      setNote(String(e));
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle action={<HelpButton topic="map.pins" size="small" />}>Pin layer</DialogTitle>
          <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <Field label="Layer name" size="small">
              <Input size="small" value={draft.name} onChange={(_, d) => setDraft({ ...draft, name: d.value })} />
            </Field>
            <ColumnOptions layer={draft} onChange={setDraft} />
            <Caption1 className={styles.muted}>
              {draft.pins.length - missing.length} of {draft.pins.length} rows have a spot.
            </Caption1>
            {missing.length > 0 && (
              <div>
                <Button size="small" disabled={busy} onClick={() => void rematch()}>
                  Match the other {missing.length} again
                </Button>
              </div>
            )}
            {note && <Caption1>{note}</Caption1>}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button appearance="primary" onClick={() => void save()}>
              Save
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function ConfirmDelete({ layer, onClose }: { layer: PinLayer; onClose: () => void }) {
  const { refresh } = usePinLayers();
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Delete “{layer.name}”?</DialogTitle>
          <DialogContent>
            Its {layer.pins.length} pins are deleted from the app data folder. This can’t be undone; export it first to keep a
            copy.
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              appearance="primary"
              onClick={() =>
                void pinsDelete(layer.id)
                  .then(refresh)
                  .then(onClose)
              }
            >
              Delete
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** The "Your pins" part of the map's side panel. */
export function PinsSection({ buildId, world }: { buildId: string; world?: number }) {
  const styles = useStyles();
  const { layers, error, refresh } = usePinLayers();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<PinLayer | null>(null);
  const [deleting, setDeleting] = useState<PinLayer | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const toggle = async (layer: PinLayer, on: boolean) => {
    await pinsSave({ ...layer, on });
    await refresh();
  };
  const exportLayer = async (layer: PinLayer) => {
    try {
      const text = await pinsExport(layer);
      const file = `${layer.name.replace(/[^\w .-]+/g, '_').slice(0, 60) || 'pins'}.pins.json`;
      const where = await saveFile(new TextEncoder().encode(text), file, 'json');
      if (where) setNote(`Saved to ${where}.`);
    } catch (e) {
      setNote(String(e));
    }
  };
  const importLayer = async () => {
    try {
      const f = await openUserFile('json');
      if (!f) return;
      const l = await pinsImport(f.text);
      await refresh();
      setNote(`Added “${l.name}” (${l.pins.length} pins).`);
    } catch (e) {
      setNote(String(e));
    }
  };

  return (
    <section className={styles.section} data-help="map-pins" aria-label="Your pins">
      <div className={styles.head}>
        <Subtitle2 as="h2" className={styles.grow}>
          Your pins
        </Subtitle2>
        <Button size="small" appearance="subtle" icon={<AddRegular />} onClick={() => setCreating(true)} title="New layer from pasted rows or a CSV file">
          New
        </Button>
        <Button size="small" appearance="subtle" icon={<ArrowUploadRegular />} onClick={() => void importLayer()} title="Import a layer file">
          Import
        </Button>
      </div>
      {layers.length === 0 && (
        <Caption1 className={styles.muted}>Pin your own list of places (strongholds, waypoints, coordinates…) on the map.</Caption1>
      )}
      {layers.map((l, li) => {
        const worlds = layerWorlds(l);
        const here = world !== undefined ? (worlds.find((w) => w.world === world)?.count ?? 0) : 0;
        const elsewhere = worlds.filter((w) => w.world !== world);
        const colours = l.colorBy != null ? colourKey(l) : null;
        return (
          <div key={l.id} className={styles.section}>
            <div className={styles.row}>
              <span className={styles.dot} style={{ backgroundColor: PIN_PALETTE[li % PIN_PALETTE.length] }} />
              <Checkbox
                className={styles.grow}
                checked={l.on}
                onChange={(_, d) => void toggle(l, Boolean(d.checked))}
                label={`${l.name} (${here} here)`}
              />
              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  <Button size="small" appearance="subtle" icon={<MoreHorizontalRegular />} aria-label={`More for ${l.name}`} />
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    <MenuItem icon={<SettingsRegular />} onClick={() => setEditing(l)}>
                      Settings…
                    </MenuItem>
                    <MenuItem icon={<ArrowDownloadRegular />} onClick={() => void exportLayer(l)}>
                      Export…
                    </MenuItem>
                    <MenuItem icon={<DeleteRegular />} onClick={() => setDeleting(l)}>
                      Delete…
                    </MenuItem>
                  </MenuList>
                </MenuPopover>
              </Menu>
            </div>
            {l.on && elsewhere.length > 0 && (
              <Caption1 className={styles.muted}>
                Also in {elsewhere.slice(0, 3).map((w) => `${w.name} (${w.count})`).join(', ')}
                {elsewhere.length > 3 && ` and ${elsewhere.length - 3} more worlds`}
              </Caption1>
            )}
            {l.on && colours && colours.size <= 12 && (
              <div className={styles.legend}>
                {[...colours].map(([v, c]) => (
                  <span key={v} className={styles.row}>
                    <span className={styles.dot} style={{ backgroundColor: c }} />
                    <Caption1>{v || '(empty)'}</Caption1>
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {error && <Caption1>{String(error)}</Caption1>}
      {note && <Caption1 className={styles.muted}>{note}</Caption1>}
      {creating && <NewPinLayerDialog buildId={buildId} world={world} onClose={() => setCreating(false)} />}
      {editing && <LayerSettingsDialog buildId={buildId} world={world} layer={editing} onClose={() => setEditing(null)} />}
      {deleting && <ConfirmDelete layer={deleting} onClose={() => setDeleting(null)} />}
    </section>
  );
}

/** A picked pin: your columns next to the spot it matched, with links. */
export function PinCard({
  layer,
  row,
  onClose,
  onOpen,
  onShowArea,
  on3d,
  onNear,
}: {
  layer: PinLayer;
  row: number;
  onClose: () => void;
  onOpen: (sno: number) => void;
  onShowArea?: () => void;
  on3d?: () => void;
  onNear?: () => void;
}) {
  const styles = useStyles();
  const pin = layer.pins[row];
  const refs = useMemo(() => {
    const s = pin?.spot;
    if (!s) return [];
    const all = [...(s.target ? [s.target] : []), ...s.links];
    return all.filter((r, i) => all.findIndex((o) => o.sno === r.sno) === i);
  }, [pin]);
  if (!pin) return null;
  const s = pin.spot;
  return (
    <section className={styles.card} aria-label="Your pin">
      <div className={styles.head}>
        <Subtitle2 as="h2" className={styles.grow}>
          {(layer.labelBy != null && pin.values[layer.labelBy]) || pin.values[layer.keyColumn] || 'Your pin'}
        </Subtitle2>
        <Button size="small" appearance="subtle" icon={<DismissRegular />} aria-label="Close" onClick={onClose} />
      </div>
      <Caption1 className={styles.muted}>
        {layer.name}, row {row + 1}
      </Caption1>
      <div className={styles.values}>
        {layer.columns.map((c, k) => (
          <FragmentRow key={k} name={c} value={pin.values[k] ?? ''} />
        ))}
      </div>
      {s && (
        <>
          <Caption1>
            {s.label} · {s.worldName} · x {s.p[0].toFixed(1)}, y {s.p[1].toFixed(1)}, z {s.p[2].toFixed(1)}
          </Caption1>
          <div className={styles.buttons}>
            {refs.map((r) => (
              <Button key={r.sno} size="small" icon={<DocumentRegular />} onClick={() => onOpen(r.sno)} title={`${r.group}/${r.name}`}>
                {r.group} {r.name}
              </Button>
            ))}
          </div>
          <div className={styles.buttons}>
            {onShowArea && (
              <Button size="small" icon={<MapRegular />} onClick={onShowArea}>
                Show the area
              </Button>
            )}
            {on3d && (
              <Button size="small" onClick={on3d}>
                Open in 3D
              </Button>
            )}
            {onNear && (
              <Button size="small" icon={<LocationRippleRegular />} onClick={onNear}>
                What's near this?
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function FragmentRow({ name, value }: { name: string; value: string }) {
  const styles = useStyles();
  return (
    <>
      <span className={styles.key}>{name}</span>
      <span>{value}</span>
    </>
  );
}
