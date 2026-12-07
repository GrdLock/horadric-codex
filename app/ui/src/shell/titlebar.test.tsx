import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const win = vi.hoisted(() => {
  let resized: (() => void) | null = null;
  return {
    maximized: false,
    minimize: vi.fn(() => Promise.resolve()),
    toggleMaximize: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    fireResized: () => resized?.(),
    onResized: (callback: () => void) => {
      resized = callback;
      return Promise.resolve(() => {
        resized = null;
      });
    },
  };
});

vi.mock('../tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tauri')>()),
  appWindow: {
    minimize: win.minimize,
    toggleMaximize: win.toggleMaximize,
    close: win.close,
    isMaximized: () => Promise.resolve(win.maximized),
    onResized: win.onResized,
  },
}));

import { TitleBar, TitleBarInner } from './TitleBar';

afterEach(() => {
  cleanup();
  win.maximized = false;
  vi.clearAllMocks();
});

describe('title bar', () => {
  test('is only drawn in the desktop app', () => {
    const { container } = render(<TitleBar />);
    expect(container.firstChild).toBeNull();
  });

  test('its buttons minimize, maximize and close the window', () => {
    render(<TitleBarInner />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close window' }));
    expect(win.minimize).toHaveBeenCalledOnce();
    expect(win.toggleMaximize).toHaveBeenCalledOnce();
    expect(win.close).toHaveBeenCalledOnce();
  });

  test('Maximize turns into Restore when the window is maximized, and back', async () => {
    render(<TitleBarInner />);
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeInTheDocument();
    win.maximized = true;
    act(() => win.fireResized());
    expect(await screen.findByRole('button', { name: 'Restore' })).toBeInTheDocument();
    win.maximized = false;
    act(() => win.fireResized());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Maximize' })).toBeInTheDocument());
  });

  test('everything but the buttons moves the window', () => {
    const { container } = render(<TitleBarInner />);
    const bar = container.firstElementChild as HTMLElement;
    expect(bar).toHaveAttribute('data-tauri-drag-region');
    for (const child of Array.from(bar.children)) {
      if (child.tagName === 'BUTTON') expect(child).not.toHaveAttribute('data-tauri-drag-region');
      else expect(child).toHaveAttribute('data-tauri-drag-region');
    }
    expect(screen.getByText('Horadric Codex')).toBeInTheDocument();
  });
});
