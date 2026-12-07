// Detective → Variables: every designer variable (the notes the game keeps on a character) in one sortable list.
import { useMemo, useState } from 'react';
import { Badge, Body1, Button, Caption1, Dropdown, Input, Option, Spinner, Tooltip } from '@fluentui/react-components';
import { SearchRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { detectiveVariables, type BuildRow, type VarFlag, type VariableRow } from '../../api';
import { formatCount } from '../../format';
import { Term } from '../../help/Term';
import { EnumNumber, ErrorNote, FileLink, pickVs, SortHeader, useToolStyles, VsPicker, type Sort, StackTable } from './common';
import type { DetectiveSearch } from '../DetectivePage';

const PAGE = 200;

export const VAR_FLAGS = ['unread', 'rare', 'new', 'changed'] as const;
const FLAG_TEXT: Record<(typeof VAR_FLAGS)[number], string> = {
  unread: 'Nothing reads it',
  rare: 'Rare reset value',
  new: 'New',
  changed: 'Changed',
};

function flagKey(f: VarFlag): (typeof VAR_FLAGS)[number] {
  return f.kind === 'rareReset' ? 'rare' : f.kind;
}

/** A duration field as stored, with what it would be in seconds as a hint (the unit isn't confirmed). */
export function durationHint(n: number): string {
  if (n <= 0) return String(n);
  const units: [number, string][] = [
    [86400, 'day'],
    [3600, 'h'],
    [60, 'min'],
  ];
  for (const [s, u] of units) {
    if (n >= s) {
      const v = n / s;
      const shown = Number.isInteger(v) ? String(v) : v.toFixed(1);
      return `${shown} ${u === 'day' && v !== 1 ? 'days' : u}`;
    }
  }
  return `${n} s`;
}

function FlagBadge({ flag }: { flag: VarFlag }) {
  switch (flag.kind) {
    case 'unread':
      return (
        <Tooltip content="No file in this build points at this variable. The server may still use it." relationship="description">
          <Badge appearance="tint" color="warning">
            Nothing reads it
          </Badge>
        </Tooltip>
      );
    case 'rareReset':
      return (
        <Tooltip
          content={`${flag.field} = ${flag.value}: only ${flag.count === 1 ? 'this variable uses' : `${flag.count} variables use`} that value.`}
          relationship="description"
        >
          <Badge appearance="tint" color="important">
            Rare reset {formatCount(flag.value)}
          </Badge>
        </Tooltip>
      );
    case 'new':
      return (
        <Badge appearance="tint" color="success">
          New
        </Badge>
      );
    case 'changed':
      return (
        <Tooltip content={flag.fields.map(([f, a, b]) => `${f}: ${a} → ${b}`).join('\n')} relationship="description">
          <Badge appearance="tint" color="brand">
            Changed ({flag.fields.length})
          </Badge>
        </Tooltip>
      );
  }
}

type SortKey = 'name' | 'table' | 'readers' | 'duration' | 'interval';

function field(r: VariableRow, f: string) {
  return r.fields.find((x) => x.field === f);
}

export function Variables({
  build,
  builds,
  search,
  go,
  onOpen,
}: {
  build: string;
  builds: BuildRow[];
  search: DetectiveSearch;
  go: (patch: Partial<DetectiveSearch>) => void;
  onOpen: (sno: number) => void;
}) {
  const styles = useToolStyles();
  const navigate = useNavigate();
  const vs = pickVs(builds, build, search.vs);
  const [shown, setShown] = useState(PAGE);
  const [sort, setSort] = useState<Sort<SortKey>>({ key: 'name', desc: false });
  const q = useQuery({
    queryKey: ['detectiveVariables', build, vs],
    queryFn: () => detectiveVariables(build, vs),
  });

  const text = (search.text ?? '').toLowerCase();
  const flag = VAR_FLAGS.find((f) => f === search.status);
  const table = search.group;
  const rows = useMemo(() => {
    const all = q.data?.rows ?? [];
    const kept = all.filter(
      (r) =>
        (!text || r.name.toLowerCase().includes(text) || r.table.name.toLowerCase().includes(text)) &&
        (!flag || r.flags.some((f) => flagKey(f) === flag)) &&
        (!table || r.table.name === table),
    );
    const num = (r: VariableRow, f: string) => field(r, f)?.value ?? 0;
    const cmp: Record<SortKey, (a: VariableRow, b: VariableRow) => number> = {
      name: (a, b) => a.name.localeCompare(b.name),
      table: (a, b) => a.table.name.localeCompare(b.table.name) || a.name.localeCompare(b.name),
      readers: (a, b) => a.readers - b.readers,
      duration: (a, b) => num(a, 'nResetDuration') - num(b, 'nResetDuration'),
      interval: (a, b) => num(a, 'nResetInterval') - num(b, 'nResetInterval'),
    };
    const sorted = [...kept].sort(cmp[sort.key]);
    return sort.desc ? sorted.reverse() : sorted;
  }, [q.data, text, flag, table, sort]);

  const openRow = (r: VariableRow) =>
    void navigate({
      to: '/entity/$build/$sno',
      params: { build, sno: String(r.table.sno) },
      search: { tab: 'fields', row: r.name },
    });

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of q.data?.rows ?? []) for (const f of r.flags) c[flagKey(f)] = (c[flagKey(f)] ?? 0) + 1;
    return c;
  }, [q.data]);

  return (
    <>
      <div className={styles.tools}>
        <Body1 className={styles.about}>
          <Term id="variable">Designer variables</Term> are the notes the game keeps on a character: counters, flags and
          timers. Each row is one variable, with the files that read it. Click a row to see all its fields.
        </Body1>
        <div className={styles.form}>
          <Input
            className={styles.input}
            contentBefore={<SearchRegular />}
            placeholder="Part of a variable or table name"
            aria-label="Filter variables"
            value={search.text ?? ''}
            onChange={(_, d) => go({ text: d.value || undefined })}
            data-help="variables-filter"
          />
          <Dropdown
            className={styles.picker}
            aria-label="Flag"
            data-help="variables-flag"
            value={flag ? FLAG_TEXT[flag] : 'Every variable'}
            selectedOptions={[flag ?? '']}
            onOptionSelect={(_, d) => go({ status: d.optionValue || undefined })}
          >
            <Option value="" text="Every variable">
              Every variable
            </Option>
            {VAR_FLAGS.map((f) => (
              <Option key={f} value={f} text={FLAG_TEXT[f]}>
                {FLAG_TEXT[f]} ({formatCount(counts[f] ?? 0)})
              </Option>
            ))}
          </Dropdown>
          <Dropdown
            className={styles.picker}
            aria-label="Table"
            value={table ?? 'Every table'}
            selectedOptions={[table ?? '']}
            onOptionSelect={(_, d) => go({ group: d.optionValue || undefined })}
          >
            <Option value="" text="Every table">
              Every table
            </Option>
            {(q.data?.tables ?? []).map((t) => (
              <Option key={t.id} value={t.name}>
                {t.name}
              </Option>
            ))}
          </Dropdown>
          <VsPicker ready={builds} build={build} vs={vs} onPick={(v) => go({ vs: v })} prefix="Changed since" />
        </div>
      </div>
      <div className={styles.scroll}>
        <ErrorNote error={q.error} />
        {q.isLoading && <Spinner size="small" label="Reading the variable tables…" />}
        {q.data && (
          <>
            <Caption1 className={styles.muted}>
              {formatCount(rows.length)} of {formatCount(q.data.rows.length)} variables in {formatCount(q.data.tables.length)}{' '}
              tables
              {q.data.removed.length > 0 && ` · ${formatCount(q.data.removed.length)} gone since the older build`}
            </Caption1>
            <StackTable className={styles.table}>
              <thead>
                <tr>
                  <SortHeader className={styles.th} label="Variable" k="name" sort={sort} onSort={setSort} />
                  <SortHeader className={styles.th} label="Table" k="table" sort={sort} onSort={setSort} />
                  <th className={styles.th}>Scope · type · storage</th>
                  <SortHeader className={styles.th} label="Resets after" k="duration" sort={sort} onSort={setSort} />
                  <SortHeader className={styles.th} label="Every" k="interval" sort={sort} onSort={setSort} />
                  <SortHeader className={styles.th} label="Read by" k="readers" sort={sort} onSort={setSort} />
                  <th className={styles.th}>Flags</th>
                </tr>
              </thead>
              <tbody data-tour="variables-rows">
                {rows.slice(0, shown).map((r) => {
                  const enumCell = (f: string) => {
                    const v = field(r, f);
                    return v ? <EnumNumber value={v.value} name={v.name} uncertain={v.uncertain} /> : '—';
                  };
                  const dur = (f: string) => {
                    const v = field(r, f)?.value;
                    return v ? (
                      <Tooltip content={`${v} (if seconds: ${durationHint(v)})`} relationship="description">
                        <span>{formatCount(v)}</span>
                      </Tooltip>
                    ) : (
                      '—'
                    );
                  };
                  return (
                    <tr key={`${r.table.id}/${r.name}`} className={styles.row} onClick={() => openRow(r)} data-tour-row={r.name}>
                      <td className={styles.td}>
                        <span className={styles.mono}>{r.name}</span>
                      </td>
                      <td className={styles.td}>
                        <Caption1>{r.table.name}</Caption1>
                      </td>
                      <td className={styles.td}>
                        {enumCell('eScope')} · {enumCell('eType')} · {enumCell('ePlayerStorage')}
                      </td>
                      <td className={styles.td}>{dur('nResetDuration')}</td>
                      <td className={styles.td}>{dur('nResetInterval')}</td>
                      <td className={styles.td}>
                        {r.readers === 0 ? (
                          <Caption1 className={styles.muted}>nothing</Caption1>
                        ) : (
                          <div className={styles.badges}>
                            {r.readerFiles.map((f) => (
                              <FileLink key={f.id} file={f} onOpen={onOpen} />
                            ))}
                            {r.readers > r.readerFiles.length && (
                              <Caption1 className={styles.muted}>+{formatCount(r.readers - r.readerFiles.length)} more</Caption1>
                            )}
                          </div>
                        )}
                      </td>
                      <td className={styles.td}>
                        <div className={styles.badges}>
                          {r.flags.map((f, i) => (
                            <FlagBadge key={i} flag={f} />
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </StackTable>
            {rows.length > shown && (
              <Button className={styles.more} onClick={() => setShown((n) => n + PAGE)}>
                Show more
              </Button>
            )}
          </>
        )}
      </div>
    </>
  );
}
