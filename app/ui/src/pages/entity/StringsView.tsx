import { useState } from 'react';
import { Body1, Caption1, makeStyles, Spinner, Switch, tokens } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { entityStrings, resolveEntity } from '../../api';
import { formatCount } from '../../format';
import { Markup } from '../../markup';
import { RefChip } from './RefChip';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '16px', overflow: 'auto', flex: '1 1 auto', minHeight: 0 },
  toolbar: { display: 'flex', alignItems: 'center', gap: '12px' },
  muted: { color: tokens.colorNeutralForeground3 },
  head: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' },
  table: { width: '100%', borderCollapse: 'collapse' },
  label: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
    verticalAlign: 'top',
    padding: '6px 16px 6px 0',
    whiteSpace: 'nowrap',
    width: '1%',
  },
  text: { padding: '6px 0', verticalAlign: 'top' },
  tr: { borderBottom: `1px solid ${tokens.colorNeutralStroke3}` },
});

export function StringsView({
  buildId,
  sno,
  selfId,
  onOpen,
}: {
  buildId: string;
  sno: number;
  /** The file's own id, to tell its own rows apart from a linked StringList. */
  selfId: number;
  onOpen: (sno: number) => void;
}) {
  const styles = useStyles();
  const [raw, setRaw] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);
  const openItem = (name: string) => {
    setNotFound(null);
    // Quests and their items often share a name; an ITEM token means the Item.
    void resolveEntity(buildId, `Item/${name}`)
      .then((item) => item ?? resolveEntity(buildId, name))
      .then((target) => (target === null ? setNotFound(name) : onOpen(target)))
      .catch(() => setNotFound(name));
  };
  const { data, isLoading, error } = useQuery({
    queryKey: ['strings', buildId, sno],
    queryFn: () => entityStrings(buildId, sno),
  });
  if (isLoading) return <Spinner size="small" label="Loading strings…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data || data.length === 0) return <Body1 className={styles.muted}>No StringList names this file.</Body1>;
  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar} data-help="entity-strings-toolbar">
        <Switch checked={raw} onChange={(_, d) => setRaw(d.checked)} label="Show raw markup" />
        {notFound && <Caption1 className={styles.muted}>No file is named {notFound} in this build.</Caption1>}
      </div>
      {data.map((table) => (
        <section key={table.list.id}>
          <div className={styles.head}>
            {table.list.id === selfId ? (
              <Caption1 className={styles.muted}>This StringList</Caption1>
            ) : (
              <RefChip
                kind="sno"
                sno={table.list.sno}
                group={table.list.group}
                name={table.list.name}
                display={null}
                status="ok"
                onOpen={onOpen}
              />
            )}
            <Caption1 className={styles.muted}>{formatCount(table.rows.length)} rows</Caption1>
          </div>
          <table className={styles.table}>
            <tbody>
              {table.rows.map((row, i) => (
                <tr key={`${row.label}-${i}`} className={styles.tr}>
                  <td className={styles.label} title={`hLabel ${row.hash}`}>
                    {row.label}
                  </td>
                  <td className={styles.text}>
                    <Markup text={row.text} raw={raw} onItem={openItem} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
