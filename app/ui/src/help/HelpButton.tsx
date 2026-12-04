// The "?" button in page headers and on file-page tabs. While mounted it is the screen's topic (F1 opens it).
import { useEffect, useState } from 'react';
import { Button, makeStyles, Tooltip } from '@fluentui/react-components';
import { QuestionCircleRegular } from '@fluentui/react-icons';
import { helpPulseWanted, openHelp, registerHelp, useHelpState, closeHelp } from './store';

const useStyles = makeStyles({
  pulse: {
    animationName: {
      '0%': { boxShadow: '0 0 0 0 rgba(96, 165, 250, 0.55)' },
      '70%': { boxShadow: '0 0 0 8px rgba(96, 165, 250, 0)' },
      '100%': { boxShadow: '0 0 0 0 rgba(96, 165, 250, 0)' },
    },
    animationDuration: '2s',
    animationIterationCount: 'infinite',
    borderRadius: '50%',
  },
});

export function HelpButton({ topic, kind, size = 'medium' }: { topic: string; kind?: string; size?: 'small' | 'medium' }) {
  const styles = useStyles();
  const { open, topic: shown } = useHelpState();
  const [pulse, setPulse] = useState(helpPulseWanted);
  useEffect(() => registerHelp({ key: topic, kind }), [topic, kind]);
  useEffect(() => {
    if (open) setPulse(false);
  }, [open]);
  const isOpen = open && shown?.key === topic && shown?.kind === kind;
  return (
    <Tooltip content="Explain this screen (F1)" relationship="label">
      <Button
        appearance="subtle"
        size={size}
        icon={<QuestionCircleRegular />}
        className={pulse ? styles.pulse : undefined}
        aria-pressed={isOpen}
        aria-expanded={isOpen}
        data-help-button=""
        onClick={() => (isOpen ? closeHelp() : openHelp({ key: topic, kind }))}
      />
    </Tooltip>
  );
}
