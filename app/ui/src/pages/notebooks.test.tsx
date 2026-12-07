// The Notebooks page with invented notebooks (no game content).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as nbApi from '../notebooks/api';
import type { Notebook } from '../notebooks/model';
import { CREDIT_MARKDOWN } from '../community/credit';

vi.mock('../notebooks/api', () => ({
  notebooksAvailable: () => true,
  notebookList: vi.fn(),
  notebookLoad: vi.fn(),
  notebookSave: vi.fn(),
  notebookDelete: vi.fn(),
  notebookImageAdd: vi.fn(),
  notebookImage: vi.fn(),
  notebookExport: vi.fn(),
  entityLogicText: vi.fn(),
}));

function notebook(): Notebook {
  return {
    version: 1,
    id: 'nb-test-1',
    title: 'Lantern notes',
    created: 1000,
    updated: 2000,
    blocks: [
      { id: 'b-1', type: 'text', text: 'First note about the lantern.' },
      { id: 'b-2', type: 'code', language: 'json', code: '{"nGlow": 3}', caption: 'Glow field' },
    ],
  };
}

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return router;
}

beforeEach(() => {
  vi.mocked(nbApi.notebookList).mockResolvedValue([{ id: 'nb-test-1', title: 'Lantern notes', updated: 2000, blocks: 2 }]);
  vi.mocked(nbApi.notebookLoad).mockResolvedValue(notebook());
  vi.mocked(nbApi.notebookSave).mockResolvedValue();
  vi.mocked(nbApi.notebookDelete).mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('notebooks page', () => {
  test('opens a notebook from the list and saves edits shortly after', async () => {
    const router = renderAt('/notebooks');
    fireEvent.click(await screen.findByRole('button', { name: /Lantern notes/ }));
    const title = await screen.findByRole('textbox', { name: 'Notebook title' });
    expect(router.state.location.search).toEqual({ id: 'nb-test-1' });
    expect(title).toHaveValue('Lantern notes');
    fireEvent.change(title, { target: { value: 'Lantern findings' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'The glow is **3**.' } });
    expect(screen.getByRole('status')).toHaveTextContent('Saving…');
    await waitFor(() => expect(nbApi.notebookSave).toHaveBeenCalledTimes(1), { timeout: 2000 });
    const saved = vi.mocked(nbApi.notebookSave).mock.calls[0][0];
    expect(saved.title).toBe('Lantern findings');
    expect(saved.blocks[0]).toMatchObject({ type: 'text', text: 'The glow is **3**.' });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'));
  });

  test('a slow save is never overlapped by the next one, and the last edit wins', async () => {
    let running = 0;
    let most = 0;
    vi.mocked(nbApi.notebookSave).mockImplementation(async () => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 900));
      running--;
    });
    renderAt('/notebooks?id=nb-test-1');
    const title = await screen.findByRole('textbox', { name: 'Notebook title' });
    fireEvent.change(title, { target: { value: 'First' } });
    await waitFor(() => expect(nbApi.notebookSave).toHaveBeenCalledTimes(1), { timeout: 2000 });
    // a new edit while the first save is still running
    fireEvent.change(title, { target: { value: 'Second' } });
    await waitFor(() => expect(nbApi.notebookSave).toHaveBeenCalledTimes(2), { timeout: 4000 });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'), { timeout: 4000 });
    expect(most).toBe(1);
    expect(vi.mocked(nbApi.notebookSave).mock.calls[1][0].title).toBe('Second');
  });

  test('blocks move and go, and the Markdown and Posts tabs show the result', async () => {
    renderAt('/notebooks?id=nb-test-1');
    const first = await screen.findByRole('region', { name: 'Note 1' });
    fireEvent.click(within(first).getByRole('button', { name: 'Move down' }));
    expect(screen.getByRole('region', { name: 'Snippet 1' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Note 2' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Markdown' }));
    const md = screen.getByLabelText('Markdown').textContent ?? '';
    // the credit line ends it while Settings → Sharing leaves it on (the default)
    expect(md).toBe(`# Lantern notes\n\nGlow field\n\`\`\`json\n{"nGlow": 3}\n\`\`\`\n\nFirst note about the lantern.\n\n${CREDIT_MARKDOWN}\n`);

    fireEvent.click(screen.getByRole('tab', { name: 'Edit' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Note 2' })).getByRole('button', { name: 'Remove' }));
    expect(screen.queryByRole('region', { name: 'Note 2' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByText('Undo'));
    expect(await screen.findByRole('region', { name: 'Note 2' })).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('region', { name: 'Note 2' })).getByRole('button', { name: 'Remove' }));
    expect(screen.queryByRole('region', { name: 'Note 2' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add a note' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'word '.repeat(80) } });
    fireEvent.click(screen.getByRole('tab', { name: 'Posts' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Characters per post' }), { target: { value: '250' } });
    const posts = screen.getAllByRole('region', { name: /^Post \d+$/ });
    expect(posts.length).toBeGreaterThan(1);
    expect(screen.getByText(`Post 1 of ${posts.length}`)).toBeInTheDocument();
    for (const p of posts) expect((p.querySelector('pre')?.textContent ?? '').length).toBeLessThanOrEqual(250);
    expect(localStorage.getItem('hc.postLength')).toBe('250');
  });

  test('deleting asks first, then removes the notebook', async () => {
    const router = renderAt('/notebooks?id=nb-test-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete this notebook' }));
    expect(await screen.findByText('Delete “Lantern notes”?')).toBeInTheDocument();
    // `hidden`: tabster marks the dialog, or the page behind it, aria-hidden on a timer in jsdom (see quitGuard.test)
    const hidden = true;
    fireEvent.click(screen.getByRole('button', { name: 'Keep it', hidden }));
    expect(nbApi.notebookDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete this notebook', hidden }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete', hidden }));
    await waitFor(() => expect(nbApi.notebookDelete).toHaveBeenCalledWith('nb-test-1'));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(nbApi.notebookSave).not.toHaveBeenCalled();
  });

  test('a new notebook starts with an empty note and opens', async () => {
    const router = renderAt('/notebooks');
    fireEvent.click(await screen.findByRole('button', { name: 'New notebook' }));
    await waitFor(() => expect(nbApi.notebookSave).toHaveBeenCalledTimes(1));
    const made = vi.mocked(nbApi.notebookSave).mock.calls[0][0];
    expect(made.title).toBe('Untitled notebook');
    expect(made.blocks).toEqual([expect.objectContaining({ type: 'text', text: '' })]);
    await waitFor(() => expect(router.state.location.search).toEqual({ id: made.id }));
  });
});
