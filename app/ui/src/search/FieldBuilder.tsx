// The field query builder: group → field (real paths from a sample, with counts) → operator → value.
import { useMemo, useState } from 'react';
import {
  Button,
  Caption1,
  Combobox,
  Dropdown,
  Field,
  Input,
  makeStyles,
  Option,
  Spinner,
  tokens,
} from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { groupCounts, groupFields } from '../api';
import { formatCount } from '../format';

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px 12px',
    alignItems: 'flex-end',
    padding: '12px',
    marginBottom: '8px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  group: { minWidth: '180px' },
  field: { minWidth: '320px', flex: '1 1 320px', maxWidth: '560px' },
  op: { minWidth: '120px' },
  value: { minWidth: '200px' },
  hint: { color: tokens.colorNeutralForeground3, flexBasis: '100%' },
  mono: { fontFamily: tokens.fontFamilyMonospace },
});

const OPS: { op: string; label: string }[] = [
  { op: '=', label: '= equals' },
  { op: '!=', label: '≠ not equal' },
  { op: '>=', label: '≥ at least' },
  { op: '<=', label: '≤ at most' },
  { op: '>', label: '> more than' },
  { op: '<', label: '< less than' },
  { op: 'contains', label: 'contains' },
  { op: '~', label: '~ text contains' },
  { op: 'exists', label: 'exists' },
];

/** Builds `Group.path op value` and hands it to `onRun`. */
export function FieldBuilder({ buildId, onRun }: { buildId: string; onRun: (query: string) => void }) {
  const styles = useStyles();
  const [group, setGroup] = useState('');
  const [groupText, setGroupText] = useState('');
  const [path, setPath] = useState('');
  const [pathText, setPathText] = useState('');
  const [op, setOp] = useState('=');
  const [value, setValue] = useState('');

  const groups = useQuery({ queryKey: ['groupCounts', buildId], queryFn: () => groupCounts(buildId) });
  const fields = useQuery({
    queryKey: ['groupFields', buildId, group],
    queryFn: () => groupFields(buildId, group),
    enabled: Boolean(group),
  });

  const groupOptions = useMemo(() => {
    const t = groupText.toLowerCase();
    return (groups.data ?? []).filter((g) => !t || g.group.toLowerCase().includes(t)).slice(0, 200);
  }, [groups.data, groupText]);

  const fieldOptions = useMemo(() => {
    const t = pathText.toLowerCase();
    return (fields.data?.fields ?? []).filter((f) => !t || f.path.toLowerCase().includes(t)).slice(0, 300);
  }, [fields.data, pathText]);

  const picked = fields.data?.fields.find((f) => f.path === path);
  const usedPath = path || pathText.trim();
  const query = group && usedPath ? `${group}.${usedPath}${op === 'exists' ? '' : ` ${op} ${value.trim()}`}` : '';
  const ready = Boolean(query) && (op === 'exists' || value.trim().length > 0);

  return (
    <div className={styles.root} role="group" aria-label="Field query builder">
      <Field label="Group" className={styles.group}>
        <Combobox
          aria-label="Group"
          placeholder="Recipe, Quest, Item…"
          value={groupText}
          selectedOptions={group ? [group] : []}
          onChange={(e) => setGroupText(e.target.value)}
          onOptionSelect={(_, d) => {
            setGroup(d.optionValue ?? '');
            setGroupText(d.optionValue ?? '');
            setPath('');
            setPathText('');
          }}
        >
          {groupOptions.map((g) => (
            <Option key={g.group} value={g.group} text={g.group}>
              {g.group} ({formatCount(g.files)})
            </Option>
          ))}
        </Combobox>
      </Field>
      <Field
        label={fields.data ? `Field (from ${formatCount(fields.data.sampled)} of ${formatCount(fields.data.groupFiles)} files)` : 'Field'}
        className={styles.field}
      >
        <Combobox
          aria-label="Field"
          placeholder={group ? 'Type part of a path, or pick one' : 'Pick a group first'}
          disabled={!group}
          freeform
          value={pathText}
          selectedOptions={path ? [path] : []}
          onChange={(e) => {
            setPathText(e.target.value);
            setPath('');
          }}
          onOptionSelect={(_, d) => {
            setPath(d.optionValue ?? '');
            setPathText(d.optionValue ?? '');
          }}
        >
          {fieldOptions.map((f) => (
            <Option key={f.path} value={f.path} text={f.path}>
              <span className={styles.mono}>{f.path}</span>
              {` · ${f.kind} · ${formatCount(f.files)} files`}
            </Option>
          ))}
        </Combobox>
      </Field>
      {fields.isFetching && <Spinner size="tiny" label="Reading fields…" />}
      <Field label="Operator" className={styles.op}>
        <Dropdown
          aria-label="Operator"
          value={OPS.find((o) => o.op === op)?.label}
          selectedOptions={[op]}
          onOptionSelect={(_, d) => setOp(d.optionValue ?? '=')}
        >
          {OPS.map((o) => (
            <Option key={o.op} value={o.op}>
              {o.label}
            </Option>
          ))}
        </Dropdown>
      </Field>
      {op !== 'exists' && (
        <Field label="Value" className={styles.value}>
          <Input
            aria-label="Value"
            value={value}
            placeholder={picked?.examples[0] ?? (picked?.kind === 'reference' ? 'Group/Name or SNO id' : '1')}
            onChange={(_, d) => setValue(d.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && ready) onRun(query);
            }}
          />
        </Field>
      )}
      <Button appearance="primary" disabled={!ready} onClick={() => onRun(query)}>
        Run query
      </Button>
      <Caption1 className={styles.hint}>
        {picked && picked.examples.length > 0 ? (
          <>
            Seen values: <span className={styles.mono}>{picked.examples.join(', ')}</span>.{' '}
          </>
        ) : null}
        Paths can be partial (the end of a path) and <span className={styles.mono}>*</span> stands for any one key; array
        indexes don't count. References match by Group/Name, name or SNO id.
        {query && (
          <>
            {' '}
            Query: <span className={styles.mono}>{query}</span>
          </>
        )}
      </Caption1>
    </div>
  );
}
