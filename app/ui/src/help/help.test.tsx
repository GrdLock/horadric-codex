import { describe, expect, it, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { COMPARE_VIEWS } from '../pages/ComparePage';
import { ENTITY_TABS } from '../pages/EntityPage';
import { DETECTIVE_TOOLS } from '../pages/detective/tools';
import { MAIN_NAV, SETTINGS_NAV } from '../nav';
import { HELP_TOPICS, resolveTopic } from './topics';
import { HELP_MAX_BULLETS, HELP_MAX_WORDS, topicWords } from './types';
import glossaryPage from '../../../../docs/glossary.md?raw';
import { GLOSSARY, isTermId } from './glossary';
import { HelpButton } from './HelpButton';
import { HelpPanel } from './HelpPanel';
import { openHelp, resetHelpForTests, toggleHelp } from './store';

/** Pages whose header topic depends on a view or tool instead of one page topic. */
const PER_VIEW = new Set(['/compare', '/detective']);

function pageKey(path: string): string {
  return path === '/' ? 'page.home' : `page.${path.slice(1)}`;
}

export function requiredHelpKeys(): string[] {
  const keys: string[] = [];
  for (const { path } of [...MAIN_NAV, SETTINGS_NAV]) if (!PER_VIEW.has(path)) keys.push(pageKey(path));
  for (const v of COMPARE_VIEWS) keys.push(`compare.${v}`);
  for (const t of DETECTIVE_TOOLS) keys.push(`detective.${t}`);
  for (const t of ENTITY_TABS) keys.push(`entity.${t}`);
  return keys;
}

// Every source file, to check that each Try this points at a control that exists.
const SOURCES = Object.values(
  import.meta.glob(['../**/*.tsx', '!../**/*.test.tsx'], { query: '?raw', import: 'default', eager: true }),
) as string[];
/** data-help values built from a template: prefix -> the ids it may end in. */
const TEMPLATES: Record<string, readonly string[]> = {
  'entity-tab-': ENTITY_TABS,
  'detective-tool-': DETECTIVE_TOOLS,
};

function targetExists(target: string): boolean {
  for (const [prefix, ids] of Object.entries(TEMPLATES)) {
    if (target.startsWith(prefix) && ids.includes(target.slice(prefix.length))) return true;
  }
  return SOURCES.some((s) => s.includes(`data-help="${target}"`));
}

describe('help topics', () => {
  it('cover every screen and tab', () => {
    const missing = requiredHelpKeys().filter((k) => !HELP_TOPICS[k]);
    expect(missing).toEqual([]);
  });

  it('stay short', () => {
    const tooLong: string[] = [];
    for (const [key, t] of Object.entries(HELP_TOPICS)) {
      if (topicWords(t) > HELP_MAX_WORDS) tooLong.push(`${key}: ${topicWords(t)} words`);
      for (const block of [t.looking, t.can, t.tells]) {
        if (block.length === 0 || block.length > HELP_MAX_BULLETS) tooLong.push(`${key}: ${block.length} bullets`);
      }
    }
    expect(tooLong).toEqual([]);
  });

  it('only mark glossary terms that exist', () => {
    const bad: string[] = [];
    for (const [key, t] of Object.entries(HELP_TOPICS)) {
      const text = [t.title, ...t.looking, ...t.can, ...t.tells, t.tryThis.text].join(' ');
      for (const m of text.matchAll(/\[\[([^\]|]+)/g)) if (!isTermId(m[1])) bad.push(`${key}: ${m[1]}`);
    }
    expect(bad).toEqual([]);
  });

  it('point Try this at controls that exist', () => {
    const bad = Object.entries(HELP_TOPICS)
      .filter(([, t]) => t.tryThis.target && !targetExists(t.tryThis.target))
      .map(([k, t]) => `${k}: ${t.tryThis.target}`);
    expect(bad).toEqual([]);
  });

  it('fall back from a kind of file to the tab', () => {
    HELP_TOPICS['entity.test-only'] = {
      title: 'Tab',
      looking: ['a'],
      can: ['b'],
      tells: ['c'],
      tryThis: { text: 'd' },
    };
    expect(resolveTopic({ key: 'entity.test-only', kind: 'quest' })?.title).toBe('Tab');
    delete HELP_TOPICS['entity.test-only'];
  });
});

describe('help panel', () => {
  beforeEach(() => {
    resetHelpForTests();
    localStorage.clear();
  });

  const topic = {
    title: 'Invented screen',
    looking: ['A list of [[sno|ids]].'],
    can: ['Click a row.'],
    tells: ['Which files match.'],
    tryThis: { text: 'Click the box.', target: 'test-box' },
  };

  it('opens from the button, F1 toggles, Escape closes', () => {
    HELP_TOPICS['test.screen'] = topic;
    render(
      <FluentProvider theme={webLightTheme}>
        <HelpButton topic="test.screen" />
        <div data-help="test-box">box</div>
        <HelpPanel />
      </FluentProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Explain this screen (F1)' }));
    expect(screen.getByRole('heading', { name: 'Invented screen' })).toBeInTheDocument();
    expect(screen.getByText('ids')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(screen.getByText('box')).toHaveAttribute('data-help-highlight');
    fireEvent.keyDown(screen.getByRole('complementary', { name: 'Explain this screen' }), { key: 'Escape' });
    expect(screen.queryByRole('heading', { name: 'Invented screen' })).toBeNull();
    act(() => toggleHelp());
    expect(screen.getByRole('heading', { name: 'Invented screen' })).toBeInTheDocument();
    delete HELP_TOPICS['test.screen'];
  });

  it('stops pulsing once help has been opened', () => {
    expect(localStorage.getItem('hc.helpOpened')).toBeNull();
    openHelp({ key: 'page.home' });
    expect(localStorage.getItem('hc.helpOpened')).toBe('1');
  });
});

describe('glossary page', () => {
  it('lists every glossary word with the same line as the app', () => {
    const page = glossaryPage.replace(/\r\n/g, '\n');
    const missing = Object.values(GLOSSARY)
      .filter((g) => !page.includes(`- **${g.term}**: ${g.short}`))
      .map((g) => g.term);
    expect(missing).toEqual([]);
  });
});
