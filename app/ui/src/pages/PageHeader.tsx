import type { ReactNode } from 'react';
import { Body1, makeStyles, Title2, tokens } from '@fluentui/react-components';
import { HelpButton } from '../help/HelpButton';

const useStyles = makeStyles({
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    marginBottom: '24px',
  },
  titleRow: { display: 'flex', alignItems: 'center', gap: '8px' },
  description: {
    color: tokens.colorNeutralForeground2,
    maxWidth: '760px',
  },
});

/** A page title with its description. `help` names the screen's "Explain this screen" topic. */
export function PageHeader({ title, description, help }: { title: string; description?: ReactNode; help?: string }) {
  const styles = useStyles();
  return (
    <div className={styles.header}>
      <div className={styles.titleRow}>
        <Title2 as="h1">{title}</Title2>
        {help && (
          <span data-tour="page-help" style={{ display: 'inline-flex' }}>
            <HelpButton topic={help} />
          </span>
        )}
      </div>
      {description ? <Body1 className={styles.description}>{description}</Body1> : null}
    </div>
  );
}
