// Settings → Storage: data the app kept for builds that are no longer indexed (compares with them, map caches, saved
// graph layouts, install choices). Nothing here is removed on its own; each row has its own Remove button.
import { useState } from 'react';
import { Body1, Button, Caption1, makeStyles, MessageBar, MessageBarBody, tokens } from '@fluentui/react-components';
import { DeleteRegular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { removeLeftover, storageLeftovers, type StoredItem } from '../../api';
import { formatBytes, formatCount } from '../../format';
import { inTauri } from '../../tauri';

const useStyles = makeStyles({
  list: { display: 'flex', flexDirection: 'column', gap: '6px', maxWidth: '900px' },
  row: {
    display: 'grid',
    gridTemplateColumns: '1fr auto auto',
    alignItems: 'center',
    gap: '12px',
    padding: '6px 10px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  what: { display: 'flex', flexDirection: 'column', minWidth: 0 },
  path: { color: tokens.colorNeutralForeground3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  muted: { color: tokens.colorNeutralForeground2 },
});

function describe(item: StoredItem): string {
  switch (item.kind) {
    case 'compare':
      return `Compare of ${item.builds[0]} and ${item.builds[1]}`;
    case 'map':
      return `Map cache of ${item.builds[0]}`;
    case 'layouts':
      return `${formatCount(item.files)} saved graph layout${item.files === 1 ? '' : 's'} of ${item.builds[0]}`;
    case 'install':
      return `Install chosen for ${item.builds[0]}`;
  }
}

const key = (i: StoredItem) => `${i.kind}:${i.builds.join('+')}:${i.path}`;

export function StorageSettings() {
  const styles = useStyles();
  const queryClient = useQueryClient();
  const { data: items = [], isPending } = useQuery({ queryKey: ['storageLeftovers'], queryFn: storageLeftovers, enabled: inTauri() });
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!inTauri()) return <Body1 className={styles.muted}>Storage is managed in the desktop app.</Body1>;

  const remove = (item: StoredItem) => {
    setRemoving(key(item));
    setError(null);
    removeLeftover(item)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => {
        setRemoving(null);
        void queryClient.invalidateQueries({ queryKey: ['storageLeftovers'] });
      });
  };
  const total = items.reduce((n, i) => n + i.bytes, 0);

  return (
    <>
      <Caption1 className={styles.muted}>
        Data kept for builds that are no longer indexed: compares with them, their map caches, saved graph layouts and
        install choices. Removing a build normally removes these with it (saved layouts only if you ask); anything listed
        here was kept or left by an older version. Nothing is removed until you click Remove.
      </Caption1>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {isPending ? null : items.length === 0 ? (
        <Body1>Nothing left over from removed builds.</Body1>
      ) : (
        <div className={styles.list} role="list" aria-label="Left over from removed builds">
          {items.map((item) => (
            <div key={key(item)} className={styles.row} role="listitem">
              <div className={styles.what}>
                <Body1>{describe(item)}</Body1>
                <Caption1 className={styles.path} title={item.path}>
                  {item.path}
                </Caption1>
              </div>
              <Caption1>{item.kind === 'install' ? '' : formatBytes(item.bytes)}</Caption1>
              <Button
                size="small"
                icon={<DeleteRegular />}
                disabled={removing !== null}
                aria-label={`Remove: ${describe(item)}`}
                onClick={() => remove(item)}
              >
                {removing === key(item) ? 'Removing…' : 'Remove'}
              </Button>
            </div>
          ))}
          {items.length > 1 && <Caption1 className={styles.muted}>{formatBytes(total)} in all</Caption1>}
        </div>
      )}
    </>
  );
}
