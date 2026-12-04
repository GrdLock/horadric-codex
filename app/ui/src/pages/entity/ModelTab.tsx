// The Model tab of Actor and Appearance pages: an Actor shows its snoAppearance, an Appearance itself.
import { lazy, Suspense } from 'react';
import { Body1, Caption1, makeStyles, Spinner, tokens } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { entityOutgoing } from '../../api';
import { RefChip, type OpenAt } from './RefChip';

const ModelView = lazy(() => import('./ModelView'));

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '8px', flex: '1 1 auto', minHeight: 0 },
  line: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** Groups whose pages get a Model tab. */
export const MODEL_GROUPS = new Set(['Actor', 'Appearance']);

export function ModelTab({
  buildId,
  sno,
  group,
  onOpen,
}: {
  buildId: string;
  sno: number;
  group: string;
  onOpen: (sno: number, at?: OpenAt) => void;
}) {
  const styles = useStyles();
  const isActor = group === 'Actor';
  const { data, isLoading, error } = useQuery({
    queryKey: ['outgoing', buildId, sno],
    queryFn: () => entityOutgoing(buildId, sno),
    enabled: isActor,
  });
  if (isActor && isLoading) return <Spinner size="small" label="Finding the appearance…" />;
  if (isActor && error) return <Body1>{String(error)}</Body1>;
  const ref = isActor ? data?.find((r) => r.target.group === 'Appearance' && r.paths.some((p) => p === '.snoAppearance')) : null;
  const appearance = isActor ? (ref?.target.sno ?? null) : sno;
  if (appearance === null)
    return <Body1 className={styles.muted}>This actor has no snoAppearance, so there is no model to show.</Body1>;
  return (
    <div className={styles.wrap}>
      {ref && (
        <div className={styles.line}>
          <Caption1 className={styles.muted}>Appearance</Caption1>
          <RefChip
            kind="sno"
            sno={ref.target.sno}
            group={ref.target.group}
            name={ref.target.name}
            display={ref.target.display}
            status={ref.target.status}
            onOpen={onOpen}
          />
        </div>
      )}
      <Suspense fallback={<Spinner size="small" label="Loading the 3D view…" />}>
        <ModelView buildId={buildId} appearance={appearance} onOpen={onOpen} />
      </Suspense>
    </div>
  );
}
