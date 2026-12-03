import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FluentProvider, makeStyles, Tooltip, webLightTheme } from '@fluentui/react-components';
import { AppFluentProvider } from './App';

const useTall = makeStyles({ tall: { height: '100%' } });

function TallProvider({ children }: { children: React.ReactNode }) {
  return (
    <FluentProvider theme={webLightTheme} className={useTall().tall}>
      {children}
    </FluentProvider>
  );
}

function portalHeights(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-portal-node]')].map((n) => getComputedStyle(n).height);
}

function withTooltip(tip: string) {
  return (
    <Tooltip content={tip} relationship="description" visible>
      <button type="button">Target</button>
    </Tooltip>
  );
}

describe('portal layers', () => {
  test('a provider class that sets a height reaches portals (what the app must avoid)', async () => {
    const { unmount } = render(<TallProvider>{withTooltip('Tall tip')}</TallProvider>);
    await screen.findAllByText('Tall tip');
    expect(portalHeights()).toContain('100%');
    unmount();
  });

  test('the app provider fills the window without stretching tooltip, menu or toast layers', async () => {
    const { unmount } = render(<AppFluentProvider dark={false}>{withTooltip('App tip')}</AppFluentProvider>);
    await screen.findAllByText('App tip');
    const heights = portalHeights();
    expect(heights.length).toBeGreaterThan(0);
    expect(heights).not.toContain('100%');
    const provider = screen.getByRole('button', { name: 'Target' }).closest('.fui-FluentProvider') as HTMLElement;
    expect(provider.style.height).toBe('100%');
    unmount();
  });
});
