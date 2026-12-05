// Detective → Server text: lines in string lists that no client file sends.
import { Badge, Body1, Button, Caption1, Dropdown, Input, Option, Spinner, Switch, Tooltip } from '@fluentui/react-components';
import { SearchRegular } from '@fluentui/react-icons';
import { useInfiniteQuery } from '@tanstack/react-query';
import { detectiveServerText, type BuildRow, type TextRow } from '../../api';
import { formatCount } from '../../format';
import { Markup } from '../../markup';
import { Term } from '../../help/Term';
import { ErrorNote, FileLink, useToolStyles, StackTable } from './common';
import type { DetectiveSearch } from '../DetectivePage';

const PAGE = 200;

function UsedBy({ row, onOpen }: { row: TextRow; onOpen: (sno: number) => void }) {
  const styles = useToolStyles();
  if (row.files === 0)
    return (
      <Tooltip content="No client file names this label, by name, by hash or as a server message." relationship="description">
        <Badge appearance="tint" color="warning">
          No sender
        </Badge>
      </Tooltip>
    );
  const how = [
    row.byName && `${row.byName} by name`,
    row.byHash && `${row.byHash} by hash${row.hashLists > 1 ? ` (${row.hashLists} lists have this label, so it may be another one)` : ''}`,
    row.byMessage && `${row.byMessage} as a server message`,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <div className={styles.badges}>
      <Tooltip content={how} relationship="description">
        <Caption1>{formatCount(row.files)} files:</Caption1>
      </Tooltip>
      {row.fileList.map((f) => (
        <FileLink key={f.id} file={f} onOpen={onOpen} />
      ))}
      {row.files > row.fileList.length && <Caption1 className={styles.muted}>+{row.files - row.fileList.length}</Caption1>}
    </div>
  );
}

export function ServerText({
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
  const others = builds.filter((b) => b.id !== build);
  const since = others.some((b) => b.id === search.since) ? search.since : undefined;
  const noSender = search.status === 'nosender';
  const templates = search.status === 'templates';
  const query = { text: search.text, list: search.group, noSender, templates, newSince: since };
  const q = useInfiniteQuery({
    queryKey: ['detectiveServerText', build, query],
    queryFn: ({ pageParam }) => detectiveServerText(build, query, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const got = pages.reduce((n, p) => n + p.rows.length, 0);
      return got < last.total ? got : undefined;
    },
  });
  const first = q.data?.pages[0];
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const sinceLabel = since ? (others.find((b) => b.id === since)?.label ?? since) : undefined;

  return (
    <>
      <div className={styles.tools}>
        <Body1 className={styles.about}>
          Lines of text in <Term id="stringlist">string lists</Term> that belong to no file of their own, and how many files
          use each one. A line with <b>no sender</b> is never named by anything in the game files, so if players see it,
          the server must send it.
        </Body1>
        <div className={styles.form}>
          <Input
            className={styles.input}
            contentBefore={<SearchRegular />}
            placeholder="Part of a label or its text"
            aria-label="Filter lines"
            value={search.text ?? ''}
            onChange={(_, d) => go({ text: d.value || undefined })}
          />
          <Dropdown
            className={styles.picker}
            aria-label="String list"
            value={search.group ?? 'Every list'}
            selectedOptions={[search.group ?? '']}
            onOptionSelect={(_, d) => go({ group: d.optionValue || undefined })}
          >
            <Option value="" text="Every list">
              Every list
            </Option>
            {(first?.lists ?? []).map((l) => (
              <Option key={l.list.id} value={l.list.name} text={l.list.name}>
                {l.list.name} ({formatCount(l.noSender)} of {formatCount(l.labels)} unsent)
              </Option>
            ))}
          </Dropdown>
          <Switch
            label="No sender only"
            checked={noSender}
            onChange={(_, d) => go({ status: d.checked ? 'nosender' : undefined })}
          />
          <Switch
            label="Blank templates only"
            checked={templates}
            onChange={(_, d) => go({ status: d.checked ? 'templates' : undefined })}
          />
          <Dropdown
            className={styles.picker}
            aria-label="New since"
            data-help="servertext-new-since"
            value={sinceLabel ? `New since ${sinceLabel}` : 'Old and new lines'}
            selectedOptions={[since ?? '']}
            onOptionSelect={(_, d) => go({ since: d.optionValue || undefined })}
          >
            <Option value="" text="Old and new lines">
              Old and new lines
            </Option>
            {others.map((b) => (
              <Option key={b.id} value={b.id} text={`New since ${b.label}`}>
                New since {b.label}
              </Option>
            ))}
          </Dropdown>
        </div>
      </div>
      <div className={styles.scroll}>
        <ErrorNote error={q.error} />
        {q.isLoading && <Spinner size="small" label="Reading the string lists…" />}
        {first && (
          <>
            <Caption1 className={styles.muted}>
              {formatCount(first.total)} of {formatCount(first.labels)} lines in {formatCount(first.lists.length)} lists
              {first.earlier.length > 0 ? ` · first builds checked: ${first.earlier.join(', ')}` : ''}
            </Caption1>
            <StackTable className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>List</th>
                  <th className={styles.th}>Label</th>
                  <th className={styles.th}>Text</th>
                  <th className={styles.th}>Used by</th>
                  <th className={styles.th}>First in</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.list.id}/${r.label}`}>
                    <td className={styles.td}>
                      <FileLink file={r.list} onOpen={onOpen} />
                    </td>
                    <td className={styles.td}>
                      <span className={styles.mono}>{r.label}</span>
                      {r.template && (
                        <>
                          {' '}
                          <Tooltip content="Only placeholders: the text is filled in when it is sent." relationship="description">
                            <Badge appearance="outline" size="small">
                              Blank template
                            </Badge>
                          </Tooltip>
                        </>
                      )}
                    </td>
                    <td className={styles.td}>
                      <Markup text={r.text} />
                    </td>
                    <td className={styles.td}>
                      <UsedBy row={r} onOpen={onOpen} />
                    </td>
                    <td className={styles.td}>
                      <Caption1>{r.firstBuild ?? 'this build'}</Caption1>
                    </td>
                  </tr>
                ))}
              </tbody>
            </StackTable>
            {q.hasNextPage && (
              <Button className={styles.more} disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                Show more
              </Button>
            )}
          </>
        )}
      </div>
    </>
  );
}
