// Detective → Calendar: everything that depends on the real-world clock.
import { useMemo, useState } from 'react';
import { Badge, Body1, Button, Caption1, Input, Spinner, Switch, Tab, TabList, Tooltip } from '@fluentui/react-components';
import { SearchRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { detectiveCalendar, type CalKind, type CalRow } from '../../api';
import { formatCount } from '../../format';
import { Term } from '../../help/Term';
import { ErrorNote, FileLink, useToolStyles, StackTable } from './common';
import { durationHint } from './Variables';
import type { DetectiveSearch } from '../DetectivePage';

const PAGE = 300;
export const CAL_KINDS: CalKind[] = ['season', 'date', 'event', 'timer'];
const KIND_TEXT: Record<CalKind, string> = {
  season: 'Season tests',
  date: 'Days and dates',
  event: 'Events and anniversaries',
  timer: 'Timers',
};
const FOUND_TEXT: Record<CalRow['foundBy'], string> = {
  'season test': 'It names a season',
  name: 'Found by name only',
  'reset time': 'Its reset time',
};

export function Calendar({
  build,
  search,
  go,
  onOpen,
}: {
  build: string;
  search: DetectiveSearch;
  go: (patch: Partial<DetectiveSearch>) => void;
  onOpen: (sno: number) => void;
}) {
  const styles = useToolStyles();
  const navigate = useNavigate();
  const [shown, setShown] = useState(PAGE);
  const q = useQuery({ queryKey: ['detectiveCalendar', build], queryFn: () => detectiveCalendar(build) });
  const kind = CAL_KINDS.find((k) => k === search.status);
  const rare = search.all === true;
  const text = (search.text ?? '').toLowerCase();
  const counts = useMemo(() => {
    const c: Partial<Record<CalKind, number>> = {};
    for (const r of q.data?.rows ?? []) c[r.kind] = (c[r.kind] ?? 0) + 1;
    return c;
  }, [q.data]);
  const rows = useMemo(
    () =>
      (q.data?.rows ?? []).filter(
        (r) =>
          (!kind || r.kind === kind) &&
          (!rare || r.rare) &&
          (!text ||
            r.file.name.toLowerCase().includes(text) ||
            (r.row ?? '').toLowerCase().includes(text) ||
            r.what.toLowerCase().includes(text)),
      ),
    [q.data, kind, rare, text],
  );
  const openRow = (r: CalRow) =>
    r.row
      ? void navigate({
          to: '/entity/$build/$sno',
          params: { build, sno: String(r.file.sno) },
          search: { tab: 'fields', row: r.row },
        })
      : onOpen(r.file.sno);

  return (
    <>
      <div className={styles.tools}>
        <Body1 className={styles.about}>
          Everything that depends on the real-world clock: <Term id="condition">conditions</Term> that test the season,
          files and rows named after a day, a date or an event, and <Term id="variable">variables</Term> with an unusual
          reset time. The game files hold no calendar dates, so days and events are found by their names.
        </Body1>
        <TabList
          size="small"
          selectedValue={kind ?? 'all'}
          onTabSelect={(_, d) => go({ status: d.value === 'all' ? undefined : String(d.value) })}
          aria-label="Kind"
          data-help="calendar-kinds"
        >
          <Tab value="all">Everything ({formatCount(q.data?.rows.length ?? 0)})</Tab>
          {CAL_KINDS.map((k) => (
            <Tab key={k} value={k}>
              {KIND_TEXT[k]} ({formatCount(counts[k] ?? 0)})
            </Tab>
          ))}
        </TabList>
        <div className={styles.form}>
          <Input
            className={styles.input}
            contentBefore={<SearchRegular />}
            placeholder="Part of a name"
            aria-label="Filter"
            value={search.text ?? ''}
            onChange={(_, d) => go({ text: d.value || undefined })}
          />
          <Switch label="Rare timers only" checked={rare} onChange={(_, d) => go({ all: d.checked || undefined })} />
        </div>
      </div>
      <div className={styles.scroll}>
        <ErrorNote error={q.error} />
        {q.isLoading && <Spinner size="small" label="Looking for clock-dependent files…" />}
        {q.data && (
          <>
            <StackTable className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>Kind</th>
                  <th className={styles.th}>What depends on the clock</th>
                  <th className={styles.th}>Where it lives</th>
                  <th className={styles.th}>What it switches on</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((r, i) => (
                  <tr key={`${r.file.id}/${r.row ?? ''}/${i}`} className={styles.row} onClick={() => openRow(r)}>
                    <td className={styles.td}>
                      <Caption1>{KIND_TEXT[r.kind]}</Caption1>
                      <br />
                      <Tooltip
                        content={
                          r.foundBy === 'name'
                            ? `Its name holds the word "${r.word}". Nothing else in the data says it is about the clock.`
                            : FOUND_TEXT[r.foundBy]
                        }
                        relationship="description"
                      >
                        <Caption1 className={styles.muted}>{FOUND_TEXT[r.foundBy]}</Caption1>
                      </Tooltip>
                    </td>
                    <td className={styles.td}>
                      {r.what}
                      {r.value !== null && (
                        <Caption1 className={styles.muted}>
                          {' '}
                          (numbers as stored; if seconds, {durationHint(r.value)})
                        </Caption1>
                      )}
                      {r.rare && (
                        <>
                          {' '}
                          <Badge appearance="tint" color="important">
                            Rare value
                          </Badge>
                        </>
                      )}
                    </td>
                    <td className={styles.td}>
                      <FileLink file={r.file} onOpen={onOpen} showGroup />
                      {r.row && <div className={styles.mono}>{r.row}</div>}
                    </td>
                    <td className={styles.td}>
                      {r.usedBy === 0 ? (
                        <Caption1 className={styles.muted}>nothing in the client files</Caption1>
                      ) : (
                        <div className={styles.badges}>
                          {r.usedByFiles.map((f) => (
                            <FileLink key={f.id} file={f} onOpen={onOpen} />
                          ))}
                          {r.usedBy > r.usedByFiles.length && (
                            <Caption1 className={styles.muted}>+{formatCount(r.usedBy - r.usedByFiles.length)} more</Caption1>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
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
