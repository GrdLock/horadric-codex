import type { ReactNode } from 'react';
import { Body1, makeStyles, Title2, tokens } from '@fluentui/react-components';

const useStyles = makeStyles({
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    marginBottom: '24px',
  },
  description: {
    color: tokens.colorNeutralForeground2,
    maxWidth: '760px',
  },
});

export function PageHeader({ title, description }: { title: string; description?: ReactNode }) {
  const styles = useStyles();
  return (
    <div className={styles.header}>
      <Title2 as="h1">{title}</Title2>
      {description ? <Body1 className={styles.description}>{description}</Body1> : null}
    </div>
  );
}
