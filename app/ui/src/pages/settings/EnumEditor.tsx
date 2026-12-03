// Settings → Enum names: the names the Logic views use for numbers the export leaves unnamed. Inferred names
// come with the app (rules/enums.seed.toml), some come from the export's own enum files, and yours win over
// both. Yours are kept in enums.json in the app data folder.
import { useMemo, useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Field,
  Input,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Select,
  Spinner,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { ArrowResetRegular, DismissRegular, EditRegular, SaveRegular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { enumTable, setEnumName, type EnumName, type EnumValue } from '../../api';
import { useBuilds } from '../../builds';
import { inTauri } from '../../tauri';
import { useUndoToast } from '../../shell/undo';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '10px' },
  controls: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '12px' },
  table: { width: '100%', borderCollapse: 'collapse' },
  th: {
    textAlign: 'left',
    color: tokens.colorNeutralForeground3,
    fontWeight: tokens.fontWeightRegular,
    fontSize: tokens.fontSizeBase200,
    padding: '4px 12px 4px 0',
  },
  td: { padding: '6px 12px 6px 0', verticalAlign: 'top', borderTop: `1px solid ${tokens.colorNeutralStroke3}` },
  value: { fontFamily: tokens.fontFamilyMonospace, width: '1%', whiteSpace: 'nowrap' },
  name: { display: 'flex', flexDirection: 'column', gap: '2px' },
  guess: { color: tokens.colorPaletteDarkOrangeForeground1, fontWeight: tokens.fontWeightSemibold },
  muted: { color: tokens.colorNeutralForeground3 },
  actions: { width: '1%', whiteSpace: 'nowrap' },
  edit: { display: 'flex', alignItems: 'center', gap: '4px' },
  add: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '8px' },
});

function sourceText(n: EnumName): string {
  if (n.source === 'user') return 'yours';
  if (n.source === 'export') return 'export';
  return `inferred${n.confidence ? ` · ${n.confidence}` : ''}`;
}

function sourceColor(n: EnumName): 'brand' | 'success' | 'warning' | 'informative' {
  if (n.source === 'user') return 'brand';
  if (n.source === 'export') return 'success';
  return n.confidence === 'high' ? 'informative' : 'warning';
}

function Row({ enumKey, v, onSave }: { enumKey: string; v: EnumValue; onSave: (value: number, name: string | null) => Promise<void> }) {
  const styles = useStyles();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(v.current.name);
  const guess = v.current.source === 'seed' && v.current.confidence !== 'high';
  const undoable = useUndoToast();
  const reset = async () => {
    const mine = v.current.name;
    await onSave(v.value, null);
    undoable(`Removed your name “${mine}” for ${v.value}`, () => onSave(v.value, mine));
  };
  const save = async () => {
    await onSave(v.value, text.trim() || null);
    setEditing(false);
  };
  return (
    <tr>
      <td className={`${styles.td} ${styles.value}`}>{v.value}</td>
      <td className={styles.td}>
        {editing ? (
          <span className={styles.edit}>
            <Input
              size="small"
              value={text}
              aria-label={`Name for ${enumKey} ${v.value}`}
              onChange={(_, d) => setText(d.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void save();
                if (e.key === 'Escape') setEditing(false);
              }}
              autoFocus
            />
            <Tooltip content="Save" relationship="label">
              <Button size="small" appearance="subtle" icon={<SaveRegular />} onClick={() => void save()} />
            </Tooltip>
            <Tooltip content="Cancel" relationship="label">
              <Button size="small" appearance="subtle" icon={<DismissRegular />} onClick={() => setEditing(false)} />
            </Tooltip>
          </span>
        ) : (
          <span className={styles.name}>
            <Body1>
              {v.current.name}
              {guess && <span className={styles.guess}> ?</span>}
            </Body1>
            {v.base && <Caption1 className={styles.muted}>was “{v.base.name}” ({sourceText(v.base)})</Caption1>}
            {v.current.note && <Caption1 className={styles.muted}>{v.current.note}</Caption1>}
          </span>
        )}
      </td>
      <td className={styles.td}>
        <Badge size="small" appearance="tint" color={sourceColor(v.current)}>
          {sourceText(v.current)}
        </Badge>
      </td>
      <td className={`${styles.td} ${styles.actions}`}>
        {!editing && (
          <Tooltip content="Rename" relationship="label">
            <Button
              size="small"
              appearance="subtle"
              icon={<EditRegular />}
              onClick={() => {
                setText(v.current.name);
                setEditing(true);
              }}
            />
          </Tooltip>
        )}
        {v.current.source === 'user' && (
          <Tooltip content={v.base ? `Back to “${v.base.name}”` : 'Remove your name'} relationship="label">
            <Button size="small" appearance="subtle" icon={<ArrowResetRegular />} onClick={() => void reset()} />
          </Tooltip>
        )}
      </td>
    </tr>
  );
}

export function EnumEditor() {
  const styles = useStyles();
  const queryClient = useQueryClient();
  const { selected } = useBuilds();
  const buildId = selected?.id ?? null;
  const { data, isLoading, error } = useQuery({ queryKey: ['enums', buildId], queryFn: () => enumTable(buildId) });
  const [key, setKey] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const [newName, setNewName] = useState('');

  const groups = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!data || !f) return data ?? [];
    return data.filter((g) => g.key.toLowerCase().includes(f) || g.values.some((v) => v.current.name.toLowerCase().includes(f)));
  }, [data, filter]);
  const current = groups.find((g) => g.key === key) ?? groups[0] ?? null;
  const values = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!current) return [];
    if (!f || current.key.toLowerCase().includes(f)) return current.values;
    return current.values.filter((v) => v.current.name.toLowerCase().includes(f));
  }, [current, filter]);

  const save = async (enumKey: string, value: number, name: string | null) => {
    setSaveError(null);
    try {
      await setEnumName(enumKey, value, name);
      await queryClient.invalidateQueries({ queryKey: ['enums'] });
      await queryClient.invalidateQueries({ queryKey: ['logic'] });
      await queryClient.invalidateQueries({ queryKey: ['conditionTree'] });
    } catch (e) {
      setSaveError(String(e));
      throw e;
    }
  };

  if (!inTauri()) return <Body1 className={styles.muted}>Enum names can be edited in the desktop app.</Body1>;
  if (isLoading) return <Spinner size="tiny" label="Loading enum names…" />;
  if (error) return <Body1>{String(error)}</Body1>;

  const addValue = Number(newValue);
  const canAdd = newKey.trim() !== '' && newValue.trim() !== '' && Number.isInteger(addValue) && newName.trim() !== '';

  return (
    <div className={styles.wrap}>
      <Body1 className={styles.muted}>
        The export leaves most enum values as plain numbers. The Logic views name them from how the data uses them (marked ?
        when that is a guess) or from the export&apos;s own enum files{selected ? ` in ${selected.label}` : ''}. Your names win
        and are kept in enums.json in the app data folder.
      </Body1>
      <div className={styles.controls}>
        <Field label="Enum">
          <Select value={current?.key ?? ''} onChange={(_, d) => setKey(d.value)}>
            {groups.map((g) => (
              <option key={g.key} value={g.key}>
                {g.key} ({g.values.length})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Find">
          <Input value={filter} placeholder="Enum or name" onChange={(_, d) => setFilter(d.value)} />
        </Field>
      </div>
      {saveError && (
        <MessageBar intent="error">
          <MessageBarBody>{saveError}</MessageBarBody>
        </MessageBar>
      )}
      {current ? (
        <table className={styles.table}>
          <thead>
            <tr>
              <th className={styles.th}>Value</th>
              <th className={styles.th}>Name</th>
              <th className={styles.th}>Source</th>
              <th className={styles.th} aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {values.map((v) => (
              <Row key={`${current.key}-${v.value}`} enumKey={current.key} v={v} onSave={(value, name) => save(current.key, value, name)} />
            ))}
          </tbody>
        </table>
      ) : (
        <Body1 className={styles.muted}>No enum matches.</Body1>
      )}
      <Caption1 className={styles.muted}>
        Name a value that has no name yet: use the enum the Logic view shows when you hover the number (for example
        eQualifier, or Type.field).
      </Caption1>
      <div className={styles.add}>
        <Field label="Enum">
          <Input value={newKey} placeholder={current?.key ?? 'eSomething'} onChange={(_, d) => setNewKey(d.value)} />
        </Field>
        <Field label="Value">
          <Input value={newValue} type="number" onChange={(_, d) => setNewValue(d.value)} />
        </Field>
        <Field label="Name">
          <Input value={newName} onChange={(_, d) => setNewName(d.value)} />
        </Field>
        <Button
          appearance="secondary"
          disabled={!canAdd}
          onClick={() =>
            void save(newKey.trim(), addValue, newName.trim()).then(() => {
              setKey(newKey.trim());
              setNewValue('');
              setNewName('');
            })
          }
        >
          Save name
        </Button>
      </div>
    </div>
  );
}
