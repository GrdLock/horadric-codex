import { Badge, Body1, makeStyles, tokens } from '@fluentui/react-components';
import { useSearch } from '@tanstack/react-router';
import { PageHeader } from './PageHeader';

const useStyles = makeStyles({
  body: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: '12px',
  },
  query: {
    fontFamily: tokens.fontFamilyMonospace,
  },
  text: {
    color: tokens.colorNeutralForeground2,
  },
});

export function SearchPage() {
  const styles = useStyles();
  const { q } = useSearch({ strict: false }) as { q?: string };
  return (
    <>
      <PageHeader
        title="Search"
        description="One box for internal names, display names, string text, SNO IDs, GBID and label hashes, and raw numbers."
      />
      <div className={styles.body}>
        <Badge appearance="tint" color="informative">
          Coming in milestone M1
        </Badge>
        {q ? (
          <Body1>
            You searched for <span className={styles.query}>{q}</span>. Results will appear here once a build is
            indexed.
          </Body1>
        ) : (
          <Body1 className={styles.text}>Type in the search box above and press Enter.</Body1>
        )}
      </div>
    </>
  );
}
