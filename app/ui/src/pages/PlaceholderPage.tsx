import { Badge, Body1, makeStyles, tokens } from '@fluentui/react-components';
import type { NavEntry } from '../nav';
import { PageHeader } from './PageHeader';

const useStyles = makeStyles({
  empty: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: '12px',
    paddingTop: '24px',
  },
  icon: {
    fontSize: '48px',
    color: tokens.colorNeutralForeground3,
  },
  text: {
    color: tokens.colorNeutralForeground2,
  },
});

/** Stand-in for a section that later milestones fill in. */
export function PlaceholderPage({ entry }: { entry: NavEntry }) {
  const styles = useStyles();
  const Icon = entry.icon;
  return (
    <>
      <PageHeader title={entry.label} description={entry.description} />
      <div className={styles.empty}>
        <Icon className={styles.icon} />
        {entry.milestone ? (
          <Badge appearance="tint" color="informative">
            Coming in milestone {entry.milestone}
          </Badge>
        ) : null}
        <Body1 className={styles.text}>Not built yet. Search, file pages and the reference graph work today.</Body1>
      </div>
    </>
  );
}
