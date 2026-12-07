// Home's Start here card, the tour chooser, the quick look and the walkthrough engine. The quick look runs over the
// real app; the engine runs an invented tour over a few invented pages. The backend is mocked with invented data.
import { useEffect, useRef, useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router';
import { App } from '../App';
import { createAppRouter } from '../router';
import * as api from '../api';
import * as tauri from '../tauri';
import { BuildsProvider } from '../builds';
import { readyBuild } from '../test/fixtures';
import {
  endTour,
  openTourChooser,
  QUICK_TOUR,
  setTours,
  startTour,
  TOUR_REVEAL,
  tourSavedStep,
  tourTarget,
  type Tour,
} from './tour';
import { TourHost, tourTiming } from './TourHost';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  listBuilds: vi.fn(),
  groupCounts: vi.fn(),
  resolveEntity: vi.fn(),
  entityHeader: vi.fn(),
  onIndexEvent: vi.fn(async () => () => undefined),
  onSnapshotEvent: vi.fn(async () => () => undefined),
}));

vi.mock('../tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tauri')>()),
  inTauri: vi.fn(() => false),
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

const realTours = [...(await import('./tour')).allTours()];

beforeEach(() => {
  vi.mocked(api.listBuilds).mockResolvedValue([readyBuild]);
  vi.mocked(api.groupCounts).mockResolvedValue([]);
});

afterEach(() => {
  endTour();
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  setTours(realTours);
  tourTiming.waitMs = 6000;
});

async function openHome() {
  const router = createAppRouter(createMemoryHistory({ initialEntries: ['/'] }));
  render(<App router={router} />);
  return screen.findByRole('button', { name: 'Take the tour' });
}

/** Take the tour → the chooser → the quick look. */
async function startQuickLook() {
  fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
  const chooser = await screen.findByRole('dialog', { name: 'Take a tour' });
  fireEvent.click(within(chooser).getByRole('button', { name: `Start ${QUICK_TOUR.title}`, hidden: true }));
  return screen.findByRole('dialog', { name: 'Tour: Pick a build' });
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

describe('tour chooser', () => {
  test('offers the quick look and the walkthroughs, which need the desktop app here', async () => {
    await openHome();
    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
    const chooser = await screen.findByRole('dialog', { name: 'Take a tour' });
    expect(within(chooser).getByText(/Spoiler/)).toBeInTheDocument();
    const cards = within(chooser).getAllByRole('group', { hidden: true });
    expect(cards).toHaveLength(realTours.length);
    expect(within(chooser).getAllByText('Walkthroughs need the desktop app.')).toHaveLength(realTours.length - 1);
  });
});

describe('quick look', () => {
  test('steps forward and back through the parts on screen', async () => {
    await openHome();
    await startQuickLook();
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
    await openHome();
    await startQuickLook();
    for (let i = 0; i < 8; i++) fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('dialog', { name: 'Tour: Help on every screen' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Tour:/ })).not.toBeInTheDocument());
  });

  test('Esc, the × button, End tour and a click outside each end it', async () => {
    await openHome();
    const gone = () => waitFor(() => expect(screen.queryByRole('dialog', { name: /^Tour:/ })).not.toBeInTheDocument());

    await startQuickLook();
    fireEvent.keyDown(window, { key: 'Escape' });
    await gone();

    await startQuickLook();
    fireEvent.click(screen.getByRole('button', { name: 'Close the tour' }));
    await gone();

    await startQuickLook();
    fireEvent.click(screen.getByRole('button', { name: 'End tour' }));
    await gone();

    await startQuickLook();
    fireEvent.mouseDown(screen.getByTestId('tour-backdrop'));
    await gone();
  });
});

// ---- the engine, over an invented tour and invented pages ----

const TEST_TOUR: Tour = {
  id: 'test-walk',
  title: 'Test walk',
  learn: 'An invented walkthrough over invented pages.',
  minutes: 1,
  needs: ['Group/Target', 'Group/Other'],
  steps: [
    { target: 'one', title: 'Look one', text: 'The first part.' },
    {
      target: 'results',
      row: 'Group/Target',
      kind: 'do',
      place: { to: '/search', q: 'target words', match: 'target' },
      title: 'Click the row',
      todo: 'Click the highlighted row.',
      text: 'Click the target row.',
      done: { file: 'Group/Target' },
    },
    { target: 'file-page', place: { file: 'Group/Target' }, title: 'The file', text: 'Its page.' },
    { target: 'never', place: { to: '/' }, title: 'Missing part', text: 'It never comes.', expect: 'a part that never comes' },
    { target: '', title: 'Recap', text: 'All done.', recap: ['First line.', 'Second line.'] },
  ],
};
const FILES = { 'Group/Target': 42, 'Group/Other': 43 };

/** A Your turn step that opens a page the next step would leave at once (like the map in the walkthroughs). */
const AWAY_TOUR: Tour = {
  id: 'test-away',
  title: 'Test away',
  learn: 'A Your turn step whose page the next step leaves.',
  minutes: 1,
  needs: ['Group/Target'],
  steps: [
    { ...TEST_TOUR.steps[1] },
    { target: 'one', place: { to: '/' }, title: 'Back home', text: 'Somewhere else.' },
  ],
};

/** Like Search's results: a listbox that draws a far-down row only once asked to scroll to it. */
function SearchStub() {
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    const list = ref.current;
    const onReveal = (e: Event) => setRevealed((e as CustomEvent<string>).detail === 'Group/Target');
    list?.addEventListener(TOUR_REVEAL, onReveal);
    return () => list?.removeEventListener(TOUR_REVEAL, onReveal);
  }, []);
  return (
    <div ref={ref} data-tour="results" role="listbox" aria-label="Results">
      <button type="button" data-tour-row="Group/Other">
        Other row
      </button>
      {revealed && (
        <button
          type="button"
          data-tour-row="Group/Target"
          onClick={() => void navigate({ to: '/entity/$build/$sno', params: { build: 'test-build', sno: '42' } })}
        >
          Target row
        </button>
      )}
    </div>
  );
}

function renderEngine(start = '/') {
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <TourHost />
      </>
    ),
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => (
      <button type="button" data-tour="one">
        One
      </button>
    ),
  });
  const search = createRoute({
    getParentRoute: () => root,
    path: '/search',
    validateSearch: (s: Record<string, unknown>) => ({ q: typeof s.q === 'string' ? s.q : undefined }),
    component: SearchStub,
  });
  const entity = createRoute({
    getParentRoute: () => root,
    path: '/entity/$build/$sno',
    validateSearch: (s: Record<string, unknown>) => ({ tab: typeof s.tab === 'string' ? s.tab : undefined }),
    component: () => <div data-tour="file-page">A file page</div>,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, search, entity]),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={new QueryClient()}>
        <BuildsProvider>
          <RouterProvider router={router} />
        </BuildsProvider>
      </QueryClientProvider>
    </FluentProvider>,
  );
  return router;
}

describe('walkthrough engine', () => {
  beforeEach(() => setTours([QUICK_TOUR, TEST_TOUR, AWAY_TOUR]));

  test('moves to a step’s page, waits for its part, and a Your turn step completes on the real action', async () => {
    const router = renderEngine();
    startTour(TEST_TOUR.id, { build: 'test-build', files: FILES });
    expect(await screen.findByRole('dialog', { name: 'Tour: Look one' })).toBeInTheDocument();
    expect(screen.getByText('Test walk · Step 1 of 5')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    // the tour goes to the search page itself and waits for the row
    expect(await screen.findByRole('dialog', { name: 'Tour: Click the row' })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/search'));
    expect(await screen.findByText('Your turn')).toBeInTheDocument();
    // the results list is a listbox like Search's, and the card stays up over it, saying what to click
    expect(screen.getByText('Click the highlighted row.')).toBeInTheDocument();
    // the arrow keys don't skip a Your turn step
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByRole('dialog', { name: 'Tour: Click the row' })).toBeInTheDocument();

    fireEvent.click(screen.getByText('Target row'));
    expect(await screen.findByRole('dialog', { name: 'Tour: The file' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/42');
  });

  test('a Your turn step that opens a page the next step leaves stays on that page until Next', async () => {
    const router = renderEngine();
    startTour(AWAY_TOUR.id, { build: 'test-build', files: FILES });
    expect(await screen.findByText('Your turn')).toBeInTheDocument();
    fireEvent.click(await screen.findByText('Target row'));

    // the opened page stays up: the card says Done, nothing covers the page, and the tour waits for Next
    expect(await screen.findByText(/Done\. Look around as long as you like/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/42');
    expect(screen.getByRole('dialog', { name: 'Tour: Click the row' })).toBeInTheDocument();
    expect(screen.queryByText('Your turn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tour-backdrop')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Do it for me' })).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 400));
    expect(router.state.location.pathname).toBe('/entity/test-build/42');

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('dialog', { name: 'Tour: Back home' })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  test('a Your turn step whose next step skips itself on the opened page still goes straight on', async () => {
    const SKIP_TOUR: Tour = {
      ...AWAY_TOUR,
      id: 'test-skip',
      steps: [
        { ...TEST_TOUR.steps[1] },
        { target: 'one', place: { to: '/' }, title: 'Skipped', text: 'Not needed.', skipWhen: { file: 'Group/Target' } },
        { target: 'file-page', place: { file: 'Group/Target' }, title: 'The file', text: 'Its page.' },
      ],
    };
    setTours([QUICK_TOUR, TEST_TOUR, SKIP_TOUR]);
    const router = renderEngine();
    startTour(SKIP_TOUR.id, { build: 'test-build', files: FILES });
    fireEvent.click(await screen.findByText('Target row'));
    expect(await screen.findByRole('dialog', { name: 'Tour: The file' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/42');
    expect(screen.queryByText(/Done\. Look around/)).not.toBeInTheDocument();
  });

  test('the card moves back into the window when the window shrinks', async () => {
    renderEngine();
    startTour(TEST_TOUR.id, { build: 'test-build', files: FILES });
    const card = await screen.findByRole('dialog', { name: 'Tour: Look one' });
    const size = { w: window.innerWidth, h: window.innerHeight };
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 240 });
      fireEvent(window, new Event('resize'));
      await waitFor(() => expect(parseFloat(card.style.left) + Math.min(340, 320 - 24)).toBeLessThanOrEqual(320 - 12 + 0.5));
      expect(parseFloat(card.style.top)).toBeLessThan(240);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: size.w });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: size.h });
    }
  });

  test('a step can ring one chip inside a part', () => {
    document.body.innerHTML = `
      <div data-tour-row="Group/Portal"><div data-tour="gates">
        <a data-tour-row="Group/Gate">Gate</a><a data-tour-row="Group/Other">Other</a>
      </div></div>`;
    expect(tourTarget({ target: 'gates', row: 'Group/Portal', pick: 'Group/Gate' })?.textContent).toBe('Gate');
    expect(tourTarget({ target: 'gates', row: 'Group/Portal', pick: 'Group/Nowhere' })).toBeNull();
    document.body.innerHTML = '';
  });

  test('Do it for me does the step instead', async () => {
    const router = renderEngine();
    startTour(TEST_TOUR.id, { from: 1, build: 'test-build', files: FILES });
    fireEvent.click(await screen.findByRole('button', { name: 'Do it for me' }));
    expect(await screen.findByRole('dialog', { name: 'Tour: The file' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/entity/test-build/42');
  });

  test('a click outside does nothing, and Esc or × ask before leaving; the place is kept', async () => {
    renderEngine();
    startTour(TEST_TOUR.id, { build: 'test-build', files: FILES });
    await screen.findByRole('dialog', { name: 'Tour: Look one' });
    fireEvent.mouseDown(screen.getByTestId('tour-backdrop'));
    expect(screen.getByRole('dialog', { name: 'Tour: Look one' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(await screen.findByText(/Leave the walkthrough\?/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByRole('dialog', { name: 'Tour: Click the row' });

    fireEvent.click(screen.getByRole('button', { name: 'Leave the walkthrough' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Tour:/ })).not.toBeInTheDocument());
    expect(tourSavedStep(TEST_TOUR.id)).toBe(1);
  });

  test('a part that never appears is said, with Retry, Skip this step and End; the last card recaps', async () => {
    tourTiming.waitMs = 200;
    renderEngine();
    startTour(TEST_TOUR.id, { from: 3, build: 'test-build', files: FILES });
    expect(await screen.findByText(/expected a part that never comes/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip this step' }));
    expect(await screen.findByRole('dialog', { name: 'Tour: Recap' })).toBeInTheDocument();
    expect(screen.getByText('Second line.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Tour:/ })).not.toBeInTheDocument());
    expect(JSON.parse(localStorage.getItem('hc.tours') ?? '{}').done).toContain(TEST_TOUR.id);
  });

  test('waits for a part while the page shows it is loading, and only then counts the wait', async () => {
    tourTiming.waitMs = 200;
    renderEngine();
    const spinner = document.createElement('div');
    spinner.className = 'fui-Spinner';
    spinner.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
    document.body.appendChild(spinner);
    try {
      startTour(TEST_TOUR.id, { from: 3, build: 'test-build', files: FILES });
      await screen.findByRole('dialog', { name: 'Tour: Missing part' });
      await new Promise((r) => setTimeout(r, 700));
      expect(screen.queryByText(/expected a part that never comes/)).not.toBeInTheDocument();
    } finally {
      spinner.remove();
    }
    // loading over: now the usual wait runs out
    expect(await screen.findByText(/expected a part that never comes/)).toBeInTheDocument();
  });

  test('the chooser disables a walkthrough whose files the build lacks, and offers to carry on', async () => {
    vi.mocked(tauri.inTauri).mockReturnValue(true);
    vi.mocked(api.resolveEntity).mockImplementation(async (_b, key) => (key === 'Group/Target' ? 42 : null));
    vi.mocked(api.entityHeader).mockResolvedValue({ status: 'ok' } as api.EntityHeader);
    renderEngine();
    openTourChooser();
    const chooser = await screen.findByRole('dialog', { name: 'Take a tour' });
    expect(await within(chooser).findByText(/lacks a file it opens: Group\/Other is not in this build/)).toBeInTheDocument();
    expect(within(chooser).getByRole('button', { name: `Start ${TEST_TOUR.title}`, hidden: true })).toBeDisabled();
    cleanup();

    vi.mocked(api.resolveEntity).mockImplementation(async (_b, key) => FILES[key as keyof typeof FILES] ?? null);
    localStorage.setItem('hc.tours', JSON.stringify({ done: [], at: { [TEST_TOUR.id]: 2 } }));
    renderEngine();
    openTourChooser();
    const again = await screen.findByRole('dialog', { name: 'Take a tour' });
    const carry = await within(again).findByRole('button', { name: 'Carry on from step 3', hidden: true });
    await waitFor(() => expect(carry).toBeEnabled());
    fireEvent.click(carry);
    expect(await screen.findByRole('dialog', { name: 'Tour: The file' })).toBeInTheDocument();
  });
});
