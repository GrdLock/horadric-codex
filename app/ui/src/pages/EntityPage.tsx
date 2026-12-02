import { Badge, Body1, makeStyles } from '@fluentui/react-components';
import { useParams } from '@tanstack/react-router';
import { PageHeader } from './PageHeader';

const useStyles = makeStyles({
  body: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '12px' },
});

export function EntityPage() {
  const styles = useStyles();
  const { build, sno } = useParams({ strict: false }) as { build?: string; sno?: string };
  return (
    <>
      <PageHeader title={`SNO ${sno ?? ''}`} description={`Build ${build ?? ''}`} />
      <div className={styles.body}>
        <Badge appearance="tint" color="informative">
          Coming in milestone M2
        </Badge>
        <Body1>The entity view (clean JSON, references both ways, strings and placements) arrives next.</Body1>
      </div>
    </>
  );
}
