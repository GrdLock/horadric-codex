// Settings → Compare noise rules: the rules that mark a field change as noise (a format change between builds)
// instead of a real change. The built-in ones come with the app; the user can turn them off and add keys and
// path rules of their own. Changes are kept in noise-rules.json in the app data folder, and compares redo their
// field diffs the next time they run.
import { useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Field,
  Input,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Spinner,
  Switch,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { AddRegular, ArrowResetRegular, DismissRegular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { noiseRules, saveNoiseRules, type NoiseSettings, type NoiseView } from '../../api';
import { inTauri } from '../../tauri';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '12px' },
  block: { display: 'flex', flexDirection: 'column', gap: '4px' },
  heading: { color: tokens.colorNeutralForeground2, fontWeight: tokens.fontWeightSemibold },
  row: { display: 'flex', alignItems: 'center', gap: '8px', minHeight: '32px' },
  mono: { fontFamily: tokens.fontFamilyMonospace },
  muted: { color: tokens.colorNeutralForeground3 },
  add: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '8px' },
  grow: { flexGrow: 1 },
});

const QUERY_KEY = ['noise-rules'];

function toggle(list: string[], id: string, off: boolean): string[] {
  const rest = list.filter((x) => x !== id);
  return off ? [...rest, id] : rest;
}

export function NoiseRulesEditor() {
  const styles = useStyles();
  const client = useQueryClient();
  const { data, error, isLoading } = useQuery({ queryKey: QUERY_KEY, queryFn: noiseRules, enabled: inTauri() });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [newKey, setNewKey] = useState('');
  const [newName, setNewName] = useState('');
  const [newPattern, setNewPattern] = useState('');

  if (!inTauri()) {
    return <Body1 className={styles.muted}>The noise rules can be edited in the app.</Body1>;
  }
  if (isLoading) return <Spinner size="tiny" label="Loading the noise rules…" labelPosition="after" />;
  if (error || !data) {
    return (
      <MessageBar intent="error">
        <MessageBarBody>Couldn't read the noise rules: {String(error ?? 'no answer')}</MessageBarBody>
      </MessageBar>
    );
  }

  const s = data.settings;
  const custom = s.keysOff.length + s.pathsOff.length + s.valuesOff.length + s.keys.length + s.paths.length > 0;

  const save = async (next: NoiseSettings): Promise<boolean> => {
    setSaving(true);
    setSaveError(null);
    try {
      const view: NoiseView = await saveNoiseRules(next);
      client.setQueryData(QUERY_KEY, view);
      // compare summaries say whether their field diffs are outdated
      void client.invalidateQueries({
        predicate: (q) => typeof q.queryKey[0] === 'string' && q.queryKey[0].startsWith('compare'),
      });
      return true;
    } catch (e) {
      setSaveError(String(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const addKey = async () => {
    const key = newKey.trim();
    if (!key) return;
    if (await save({ ...s, keys: [...s.keys, key] })) setNewKey('');
  };
  const addPath = async () => {
    const pattern = newPattern.trim();
    if (!pattern) return;
    if (await save({ ...s, paths: [...s.paths, { name: newName.trim(), pattern }] })) {
      setNewName('');
      setNewPattern('');
    }
  };

  return (
    <div className={styles.wrap}>
      <Body1 className={styles.muted}>
        Compare marks a field change as noise when one of these rules explains it: a format change between builds,
        not a content change. Files whose changes are all noise count as format only. Changing a rule redoes the
        field diffs of your compares the next time they run.
      </Body1>
      {saveError && (
        <MessageBar intent="error">
          <MessageBarBody>{saveError}</MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.block}>
        <Caption1 className={styles.heading}>Keys ignored everywhere</Caption1>
        {data.keys.map((k) => (
          <div key={k.id} className={styles.row}>
            <Switch
              checked={!s.keysOff.includes(k.id)}
              disabled={saving}
              onChange={(_, d) => void save({ ...s, keysOff: toggle(s.keysOff, k.id, !d.checked) })}
              label={<span className={styles.mono}>{k.name}</span>}
            />
          </div>
        ))}
        {s.keys.map((k) => (
          <div key={k} className={styles.row}>
            <span className={styles.mono}>{k}</span>
            <Caption1 className={styles.muted}>yours</Caption1>
            <Tooltip content={`Remove ${k}`} relationship="label">
              <Button
                size="small"
                appearance="subtle"
                icon={<DismissRegular />}
                disabled={saving}
                onClick={() => void save({ ...s, keys: s.keys.filter((x) => x !== k) })}
              />
            </Tooltip>
          </div>
        ))}
        <div className={styles.add}>
          <Field label="Add a key">
            <Input
              className={styles.mono}
              value={newKey}
              placeholder="unk_1234abcd"
              onChange={(_, d) => setNewKey(d.value)}
              onKeyDown={(e) => e.key === 'Enter' && void addKey()}
            />
          </Field>
          <Button icon={<AddRegular />} disabled={saving || !newKey.trim()} onClick={() => void addKey()}>
            Add key
          </Button>
        </div>
      </div>

      <div className={styles.block}>
        <Caption1 className={styles.heading}>Field paths</Caption1>
        <Caption1 className={styles.muted}>
          Paths look like <span className={styles.mono}>.arQuestPhases[].dwUID</span>. A pattern is plain text found
          anywhere in the path; start it with <span className={styles.mono}>^</span> to match the start of the path, end
          it with <span className={styles.mono}>$</span> to match the end.
        </Caption1>
        {data.paths.map((r) => (
          <div key={r.id} className={styles.row}>
            <Switch
              checked={!s.pathsOff.includes(r.id)}
              disabled={saving}
              onChange={(_, d) => void save({ ...s, pathsOff: toggle(s.pathsOff, r.id, !d.checked) })}
              label={
                <>
                  {r.name} <span className={mergeClasses(styles.mono, styles.muted)}>{r.id}</span>
                </>
              }
            />
          </div>
        ))}
        {s.paths.map((r) => (
          <div key={`${r.name}\u0000${r.pattern}`} className={styles.row}>
            <span>{r.name}</span>
            <span className={mergeClasses(styles.mono, styles.muted)}>{r.pattern}</span>
            <Caption1 className={styles.muted}>yours</Caption1>
            <Tooltip content={`Remove ${r.name}`} relationship="label">
              <Button
                size="small"
                appearance="subtle"
                icon={<DismissRegular />}
                disabled={saving}
                onClick={() =>
                  void save({ ...s, paths: s.paths.filter((x) => x.name !== r.name || x.pattern !== r.pattern) })
                }
              />
            </Tooltip>
          </div>
        ))}
        <div className={styles.add}>
          <Field label="Rule name">
            <Input value={newName} placeholder="baked lighting" onChange={(_, d) => setNewName(d.value)} />
          </Field>
          <Field label="Path pattern" className={styles.grow}>
            <Input
              className={styles.mono}
              value={newPattern}
              placeholder=".tBakedLighting"
              onChange={(_, d) => setNewPattern(d.value)}
              onKeyDown={(e) => e.key === 'Enter' && void addPath()}
            />
          </Field>
          <Button icon={<AddRegular />} disabled={saving || !newPattern.trim()} onClick={() => void addPath()}>
            Add rule
          </Button>
        </div>
      </div>

      <div className={styles.block}>
        <Caption1 className={styles.heading}>Value rules</Caption1>
        {data.values.map((r) => (
          <div key={r.id} className={styles.row}>
            <Switch
              checked={!s.valuesOff.includes(r.id)}
              disabled={saving}
              onChange={(_, d) => void save({ ...s, valuesOff: toggle(s.valuesOff, r.id, !d.checked) })}
              label={
                <>
                  {r.name} <span className={styles.muted}>— {r.description}</span>
                </>
              }
            />
          </div>
        ))}
      </div>

      {custom && (
        <div>
          <Button
            icon={<ArrowResetRegular />}
            disabled={saving}
            onClick={() => void save({ keysOff: [], pathsOff: [], valuesOff: [], keys: [], paths: [] })}
          >
            Reset to the built-in rules
          </Button>
        </div>
      )}
    </div>
  );
}
