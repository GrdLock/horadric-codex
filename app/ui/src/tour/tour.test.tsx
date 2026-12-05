// Home's Start here card and the guided tour: the card hides and comes back, the tour steps through the frame and
// ends on Esc, the × button, End tour or a click outside its card. The backend is mocked with invented data.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as api from '../api';
import { readyBuild } from '../test/fixtures';
import { endTour } from './tour';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  listBuilds: vi.fn(),
  groupCounts: vi.fn(),
}));

// jsdom has no layout: give every element a box, so the tour counts its targets as on screen
const realRect = Element.prototype.getBoundingClientRect;
beforeAll(() => {
  Element.prototype.getBoundingClientRect = () =>
    ({ x: 10, y: 10, top: 10, left: 10, width: 100, height: 30, right: 110, bottom: 40, toJSON: () => ({}) }) as DOMRect;
});
afterAll(() => {
  Element.prototype.getBoundingClientRect = realRect;
});

beforeEach(() => {
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
  vi.mocked(api.groupCounts).mockResolvedValue([]);
});

afterEach(() => {
  endTour();
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

async function openHome() {
  const router = createAppRouter(createMemoryHistory({ initialEntries: ['/'] }));
  render(<App router={router} />);
  return screen.findByRole('button', { name: 'Take the tour' });
}

describe('start here', () => {
  test('hides with × and comes back from the toolbar', async () => {
    await openHome();
    expect(screen.getByRole('button', { name: 'Open Search' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide Start here' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Take the tour' })).not.toBeInTheDocument());
    expect(localStorage.getItem('hc.startHere')).toBe('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Start here' }));
    expect(await screen.findByRole('button', { name: 'Take the tour' })).toBeInTheDocument();
    expect(localStorage.getItem('hc.startHere')).toBeNull();
  });
});

describe('guided tour', () => {
  test('steps forward and back through the parts on screen', async () => {
    fireEvent.click(await openHome());
    expect(await screen.findByRole('dialog', { name: 'Tour: Pick a build' })).toBeInTheDocument();
    // build, search, six sections and the ? button (the leads need the desktop app)
    expect(screen.getByText('Step 1 of 9')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('dialog', { name: 'Tour: Search anything' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(await screen.findByRole('dialog', { name: 'Tour: Search' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('dialog', { name: 'Tour: Search anything' })).toBeInTheDocument();
  });

  test('the last step says Done and ends the tour', async () => {
    fireEvent.click(await openHome());
    await screen.findByRole('dialog', { name: 'Tour: Pick a build' });
    for (let i = 0; i < 8; i++) fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('dialog', { name: 'Tour: Help on every screen' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Tour:/ })).not.toBeInTheDocument());
  });

  test('Esc, the × button, End tour and a click outside each end it', async () => {
    const start = await openHome();
    const gone = () => waitFor(() => expect(screen.queryByRole('dialog', { name: /^Tour:/ })).not.toBeInTheDocument());

    fireEvent.click(start);
    await screen.findByRole('dialog', { name: 'Tour: Pick a build' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await gone();

    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close the tour' }));
    await gone();

    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
    fireEvent.click(await screen.findByRole('button', { name: 'End tour' }));
    await gone();

    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
    fireEvent.mouseDown(await screen.findByTestId('tour-backdrop'));
    await gone();
  });
});
