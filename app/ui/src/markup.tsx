// Renders the markup used in StringList text: {c_*}…{/c} colours, {icon:…}, {if:…}…{/if}, {ITEM:…},
// [SF_n] and other {…} tokens. Unknown tokens are shown, never dropped.
import type { ReactNode } from 'react';
import { makeStyles, tokens } from '@fluentui/react-components';

const COLORS: Record<string, string> = {
  red: '#e05555',
  green: '#4caf50',
  yellow: '#d9b632',
  gold: '#c9a227',
  orange: '#e08a30',
  blue: '#4a8fe0',
  gray: '#909090',
  grey: '#909090',
  white: 'inherit',
  legendary: '#e08a30',
  unique: '#c9a227',
  rare: '#d9b632',
  magic: '#6a8fe0',
  set: '#4caf50',
  important: '#d9b632',
  number: '#4a8fe0',
};

const useStyles = makeStyles({
  text: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  token: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    borderRadius: tokens.borderRadiusSmall,
    padding: '0 3px',
    margin: '0 1px',
  },
  item: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorBrandForegroundLink,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    border: 'none',
    borderRadius: tokens.borderRadiusSmall,
    padding: '0 3px',
    margin: '0 1px',
    cursor: 'pointer',
    ':hover': { textDecorationLine: 'underline' },
  },
  tag: {
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    textTransform: 'uppercase',
    color: tokens.colorBrandForeground1,
    border: `1px solid ${tokens.colorBrandStroke2}`,
    borderRadius: tokens.borderRadiusSmall,
    padding: '0 3px',
    margin: '0 2px',
  },
});

const TOKEN = /\{[^{}\n]*\}|\[SF_\d+\]/g;

function colorFor(name: string): string {
  const key = name.replace(/^c_/, '').toLowerCase();
  return COLORS[key] ?? tokens.colorBrandForeground1;
}

/** One-line text for names and titles: icons and colour tags dropped, other tokens kept. */
export function plainText(text: string): string {
  return text
    .replace(/\{icon:[^{}\n]*\}|\{\/?c(_[\w]+)?\}/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** StringList text with markup rendered, or the raw text when `raw` is set. */
export function Markup({
  text,
  raw = false,
  onItem,
}: {
  text: string;
  raw?: boolean;
  /** Opens the file an `{ITEM:name}` token names; without it the token is shown as text. */
  onItem?: (name: string) => void;
}) {
  const styles = useStyles();
  if (raw) return <span className={styles.text}>{text}</span>;

  // A stack of open colour spans; each holds the children collected inside it.
  const stack: { color: string | null; children: ReactNode[] }[] = [{ color: null, children: [] }];
  const push = (node: ReactNode) => stack[stack.length - 1].children.push(node);
  const close = () => {
    const top = stack.pop();
    if (!top) return;
    push(
      <span key={`c${stack.length}-${stack[stack.length - 1].children.length}`} style={{ color: top.color ?? undefined }}>
        {top.children}
      </span>,
    );
  };

  let last = 0;
  let n = 0;
  for (const match of text.matchAll(TOKEN)) {
    const at = match.index ?? 0;
    if (at > last) push(text.slice(last, at));
    last = at + match[0].length;
    const tok = match[0];
    const inner = tok.slice(1, -1);
    n += 1;
    if (/^c_[\w]+$/i.test(inner)) {
      stack.push({ color: colorFor(inner), children: [] });
    } else if (/^\/c(_[\w]+)?$/i.test(inner)) {
      if (stack.length > 1) close();
    } else if (/^if\b/i.test(inner)) {
      push(
        <span key={`t${n}`} className={styles.tag} title={tok}>
          if
        </span>,
      );
    } else if (/^\/if$/i.test(inner) || /^else$/i.test(inner)) {
      push(
        <span key={`t${n}`} className={styles.tag} title={tok}>
          {inner.toLowerCase() === 'else' ? 'else' : 'end if'}
        </span>,
      );
    } else if (onItem && /^item:/i.test(inner)) {
      const name = inner.slice(5);
      push(
        <button key={`t${n}`} type="button" className={styles.item} title={`Open ${name}`} onClick={() => onItem(name)}>
          {name}
        </button>,
      );
    } else {
      push(
        <span key={`t${n}`} className={styles.token} title={tok}>
          {/^icon:/i.test(inner) ? `◆ ${inner.slice(5)}` : tok}
        </span>,
      );
    }
  }
  if (last < text.length) push(text.slice(last));
  while (stack.length > 1) close();
  return <span className={styles.text}>{stack[0].children}</span>;
}
