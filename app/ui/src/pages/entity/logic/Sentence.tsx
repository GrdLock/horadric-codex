// Pieces of a readable-logic sentence: plain text, values, reference chips, enum names (with a "?" when the
// name is a guess) and quest phase/objective references.
import { createContext, Fragment, useContext } from 'react';
import { makeStyles, mergeClasses, tokens, Tooltip } from '@fluentui/react-components';
import type { JsonLink, LogicPart, RefTarget } from '../../../api';
import { RefChip } from '../RefChip';
import { nameOf } from '../../../names';

export interface LogicContextValue {
  buildId: string;
  onOpen: (sno: number) => void;
  /** Show each leaf's fields under its sentence. */
  showFields: boolean;
  /** Scrolls to a phase of the quest being shown (quest flow only). */
  onPhase?: (uid: number) => void;
}

export const LogicContext = createContext<LogicContextValue>({ buildId: '', onOpen: () => undefined, showFields: false });

export function useLogic(): LogicContextValue {
  return useContext(LogicContext);
}

const useStyles = makeStyles({
  value: { fontWeight: tokens.fontWeightSemibold },
  named: {
    fontWeight: tokens.fontWeightSemibold,
    textDecorationLine: 'underline',
    textDecorationStyle: 'dotted',
    textDecorationColor: tokens.colorNeutralStroke1,
    textUnderlineOffset: '3px',
    cursor: 'help',
  },
  guess: {
    color: tokens.colorPaletteDarkOrangeForeground1,
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase100,
    verticalAlign: 'super',
    marginLeft: '1px',
  },
  raw: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    cursor: 'help',
  },
  step: {
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorBrandForeground1,
    cursor: 'help',
    textDecorationLine: 'underline',
    textDecorationStyle: 'dotted',
    textUnderlineOffset: '3px',
  },
  stepButton: {
    border: 'none',
    backgroundColor: 'transparent',
    padding: 0,
    fontFamily: 'inherit',
    fontSize: 'inherit',
    lineHeight: 'inherit',
    cursor: 'pointer',
  },
  tip: { display: 'flex', flexDirection: 'column', gap: '2px', maxWidth: '360px' },
  tipMuted: { color: tokens.colorNeutralForeground3 },
});

/** A JSON link as a reference chip. */
export function LinkChip({ link }: { link: JsonLink }) {
  const { onOpen } = useLogic();
  return (
    <RefChip
      kind={link.kind}
      sno={link.sno}
      group={link.group}
      name={link.name}
      display={link.display}
      status={link.status}
      detail={link.kind === 'marker' && link.value !== null ? `#${link.value}` : link.detail}
      onOpen={onOpen}
    />
  );
}

/** An index target as a reference chip. */
export function TargetChip({ target }: { target: RefTarget }) {
  const { onOpen } = useLogic();
  return (
    <RefChip
      kind="sno"
      sno={target.sno}
      group={target.group}
      name={target.name}
      display={target.display}
      status={target.status}
      onOpen={onOpen}
    />
  );
}

const SOURCE_TEXT: Record<string, string> = {
  seed: 'inferred from the data',
  export: 'named by the export',
  user: 'your name',
};

function EnumPart({ part }: { part: Extract<LogicPart, { t: 'enum' }> }) {
  const styles = useStyles();
  const keyText = part.key ?? part.field;
  if (!part.name) {
    return (
      <Tooltip
        relationship="description"
        content={
          <div className={styles.tip}>
            <span>
              No name is known for value {part.value} of {keyText}.
            </span>
            <span className={styles.tipMuted}>You can name it in Settings → Enum names.</span>
          </div>
        }
      >
        <span className={styles.raw} tabIndex={0}>
          {part.field} {part.value}
        </span>
      </Tooltip>
    );
  }
  const source = part.source ? SOURCE_TEXT[part.source] : null;
  const how = part.source === 'seed' && part.confidence ? `${source}, ${part.confidence} confidence` : source;
  return (
    <Tooltip
      relationship="description"
      content={
        <div className={styles.tip}>
          <span>
            {keyText} = {part.value}
          </span>
          {how && <span className={styles.tipMuted}>{how}</span>}
          {part.note && <span>{part.note}</span>}
        </div>
      }
    >
      <span className={styles.named} tabIndex={0}>
        {part.name}
        {part.uncertain && <span className={styles.guess}>?</span>}
      </span>
    </Tooltip>
  );
}

function StepPart({ part }: { part: Extract<LogicPart, { t: 'step' }> }) {
  const styles = useStyles();
  const { onPhase } = useLogic();
  const label = `${part.kind === 'phase' ? 'phase' : 'objective'} ${part.uid}`;
  const tip = part.text ?? (part.quest ? 'No journal text for this one.' : 'The quest is not set.');
  const jump = part.kind === 'phase' && onPhase ? () => onPhase(part.uid) : undefined;
  return (
    <Tooltip relationship="description" content={<div className={styles.tip}>{tip}</div>}>
      {jump ? (
        <button type="button" className={mergeClasses(styles.step, styles.stepButton)} onClick={jump}>
          {label}
        </button>
      ) : (
        <span className={styles.step} tabIndex={0}>
          {label}
        </span>
      )}
    </Tooltip>
  );
}

/** Renders a sentence. */
export function Sentence({ parts }: { parts: LogicPart[] }) {
  const styles = useStyles();
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {p.t === 'text' && p.text}
          {p.t === 'value' && <span className={styles.value}>{p.text}</span>}
          {p.t === 'link' && <LinkChip link={p.link} />}
          {p.t === 'enum' && <EnumPart part={p} />}
          {p.t === 'step' && <StepPart part={p} />}
        </Fragment>
      ))}
    </>
  );
}

/** Plain text of a sentence (labels, tests). */
export function sentenceText(parts: LogicPart[]): string {
  return parts
    .map((p) => {
      switch (p.t) {
        case 'text':
        case 'value':
          return p.text;
        case 'link':
          return nameOf(p.link.display, p.link.name, p.link.sno);
        case 'enum':
          return p.name ? `${p.name}${p.uncertain ? '?' : ''}` : `${p.field} ${p.value}`;
        case 'step':
          return `${p.kind === 'phase' ? 'phase' : 'objective'} ${p.uid}`;
      }
    })
    .join('');
}
