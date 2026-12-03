import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from './App';
import { createAppRouter } from './router';
import { ALL_NAV } from './nav';

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('app shell', () => {
  test('shows every section in the navigation and opens on Home', async () => {
    renderAt('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
    for (const entry of ALL_NAV) {
      expect(screen.getAllByText(entry.label).length).toBeGreaterThan(0);
    }
  });

  test('notebooks explain that they need the desktop app outside it', async () => {
    renderAt('/notebooks');
    expect(await screen.findByRole('heading', { level: 1, name: 'Notebooks' })).toBeInTheDocument();
    expect(screen.getByText(/only work in the Horadric Codex window/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New notebook' })).toBeDisabled();
  });

  test('Ctrl+K focuses the search box and Enter opens the search page with the query', async () => {
    const router = renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const box = screen.getByRole('searchbox', { name: 'Search' });
    expect(box).toHaveFocus();
    fireEvent.change(box, { target: { value: 'Test_Cellar' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Search' })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ q: 'Test_Cellar', open: true });
  });

  test('Ctrl+9 opens Settings, where the theme choice is remembered', async () => {
    renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    fireEvent.keyDown(window, { key: '9', ctrlKey: true });
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Dark'));
    expect(screen.getByLabelText('Dark')).toBeChecked();
    expect(localStorage.getItem('hc.themeMode')).toBe('dark');
  });

  test('Back and Forward buttons follow the history', async () => {
    const router = renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    const back = screen.getByRole('button', { name: 'Back (Alt+←)' });
    const forward = screen.getByRole('button', { name: 'Forward (Alt+→)' });
    expect(back).toHaveAttribute('aria-disabled', 'true');
    expect(forward).toHaveAttribute('aria-disabled', 'true');

    fireEvent.keyDown(window, { key: '9', ctrlKey: true });
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    await waitFor(() => expect(back).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(back);
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    await waitFor(() => expect(forward).not.toHaveAttribute('aria-disabled', 'true'));
    expect(back).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(forward);
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    await waitFor(() => expect(forward).toHaveAttribute('aria-disabled', 'true'));
  });

  test('? opens the keyboard shortcuts list', async () => {
    renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    fireEvent.keyDown(document.body, { key: '?' });
    expect(await screen.findByText('Keyboard shortcuts')).toBeInTheDocument();
  });
});
