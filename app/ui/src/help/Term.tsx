// A glossary word, placed on purpose: dotted underline, one-line definition on hover or focus.
import type { ReactNode } from 'react';
import { makeStyles, tokens, Tooltip } from '@fluentui/react-components';
import { GLOSSARY, isTermId, type TermId } from './glossary';

const useStyles = makeStyles({
  term: {
    textDecorationLine: 'underline',
    textDecorationStyle: 'dotted',
    textDecorationColor: tokens.colorNeutralForeground3,
    textUnderlineOffset: '3px',
    cursor: 'help',
  },
});

export function Term({ id, children }: { id: TermId; children?: ReactNode }) {
  const styles = useStyles();
  const entry = GLOSSARY[id];
  return (
    <Tooltip content={entry.short} relationship="description" withArrow>
      <span className={styles.term} tabIndex={0}>
        {children ?? entry.term}
      </span>
    </Tooltip>
  );
}

/** Renders topic text, turning [[id]] and [[id|text]] marks into <Term>s. Unknown ids show as plain text. */
export function TermText({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const re = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const [, id, shown] = m;
    out.push(isTermId(id) ? <Term key={m.index} id={id}>{shown}</Term> : (shown ?? id));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
