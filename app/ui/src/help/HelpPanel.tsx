// The help panel beside the content: four short blocks for the screen on show, and "Show me" for its Try this.
// Data screens also have a Technical tab: where the data comes from, how it's linked and decided, and its limits.
import { useEffect, useRef } from 'react';
import { Body1, Button, makeStaticStyles, makeStyles, mergeClasses, Subtitle1, Subtitle2, Tab, TabList, tokens } from '@fluentui/react-components';
import { DismissRegular, LightbulbRegular, SparkleRegular } from '@fluentui/react-icons';
import { openTourChooser } from '../tour/tour';
import { closeHelp, helpTab, setHelpTab, useHelpState, type HelpTab } from './store';
import { resolveTech, resolveTopic } from './topics';
import { TechText, TermText } from './Term';
import type { TechTopic } from './types';

const useStatic = makeStaticStyles({
  '[data-help-highlight]': {
    outline: `3px solid ${tokens.colorBrandStroke1}`,
    outlineOffset: '2px',
    borderRadius: '4px',
    transition: 'outline-color 0.3s',
  },
});

const useStyles = makeStyles({
  panel: {
    width: '340px',
    flexShrink: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
    padding: '20px 18px',
    overflowY: 'auto',
    borderLeft: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  head: { display: 'flex', alignItems: 'center', gap: '8px' },
  title: { flex: '1 1 auto', minWidth: 0, margin: 0 },
  block: { display: 'flex', flexDirection: 'column', gap: '4px' },
  tabs: { marginTop: '-6px', marginLeft: '-10px' },
  techList: { margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '6px' },
  list: { margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '4px' },
  muted: { color: tokens.colorNeutralForeground3 },
  try: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '10px 12px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundPressed,
  },
});

/** Highlights the control a topic's Try this points at for a few seconds. Returns false when it isn't on screen. */
export function highlightTarget(target: string): boolean {
  const el = document.querySelector<HTMLElement>(`[data-help="${CSS.escape(target)}"]`);
  if (!el) return false;
  el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  el.setAttribute('data-help-highlight', '');
  window.setTimeout(() => el.removeAttribute('data-help-highlight'), 2600);
  return true;
}

function Block({ title, items }: { title: string; items: string[] }) {
  const styles = useStyles();
  return (
    <div className={styles.block}>
      <Subtitle2 as="h3">{title}</Subtitle2>
      <ul className={styles.list}>
        {items.map((t, i) => (
          <li key={i}>
            <Body1>
              <TermText text={t} />
            </Body1>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TechBlock({ title, items }: { title: string; items: string[] }) {
  const styles = useStyles();
  return (
    <div className={styles.block}>
      <Subtitle2 as="h3">{title}</Subtitle2>
      <ul className={styles.techList}>
        {items.map((t, i) => (
          <li key={i}>
            <Body1>
              <TechText text={t} />
            </Body1>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Technical({ tech }: { tech: TechTopic }) {
  return (
    <>
      <TechBlock title="Where the data comes from" items={tech.source} />
      <TechBlock title="How it's linked" items={tech.links} />
      <TechBlock title="How it decides" items={tech.rules} />
      <TechBlock title="Limits" items={tech.limits} />
    </>
  );
}

export function HelpPanel() {
  useStatic();
  const styles = useStyles();
  const { open, topic } = useHelpState();
  const ref = useRef<HTMLElement>(null);
  const t = resolveTopic(topic);
  const tech = resolveTech(topic);
  const tab: HelpTab = tech ? helpTab() : 'basics';

  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open, topic?.key, topic?.kind]);

  if (!open) return null;
  const close = () => {
    closeHelp();
    document.querySelector<HTMLElement>('[data-help-button][aria-expanded="true"]')?.focus();
  };
  return (
    <aside
      ref={ref}
      className={mergeClasses('hc-help', styles.panel)}
      tabIndex={-1}
      aria-label="Explain this screen"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className={styles.head}>
        <Subtitle1 as="h2" className={styles.title}>
          {t?.title ?? 'No help yet'}
        </Subtitle1>
        <Button appearance="subtle" icon={<DismissRegular />} aria-label="Close help (Esc)" onClick={close} />
      </div>
      {tech && (
        <TabList
          className={styles.tabs}
          size="small"
          selectedValue={tab}
          onTabSelect={(_, d) => setHelpTab(d.value as HelpTab)}
          aria-label="Kind of help"
        >
          <Tab value="basics">Basics</Tab>
          <Tab value="technical">Technical</Tab>
        </TabList>
      )}
      {tech && tab === 'technical' ? (
        <Technical tech={tech} />
      ) : t ? (
        <>
          <Block title="What you're looking at" items={t.looking} />
          <Block title="What you can do here" items={t.can} />
          <Block title="What it can tell you" items={t.tells} />
          <div className={styles.try}>
            <Subtitle2 as="h3">Try this</Subtitle2>
            <Body1>
              <TermText text={t.tryThis.text} />
            </Body1>
            {t.tryThis.target && (
              <Button
                size="small"
                icon={<LightbulbRegular />}
                onClick={() => t.tryThis.target && highlightTarget(t.tryThis.target)}
              >
                Show me
              </Button>
            )}
          </div>
        </>
      ) : (
        <Body1 className={styles.muted}>This screen has no explanation yet.</Body1>
      )}
      <div>
        <Button size="small" appearance="subtle" icon={<SparkleRegular />} onClick={openTourChooser}>
          Take a tour
        </Button>
      </div>
    </aside>
  );
}
