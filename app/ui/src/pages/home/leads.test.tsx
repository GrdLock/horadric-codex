// Home's leads: counted one after another from the (mocked) index, each opening its Detective tool. Invented data.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as api from '../../api';
import { readyBuild } from '../../test/fixtures';
import { Leads } from './Leads';

const navigate = vi.fn();
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate,
}));

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  detectiveServerText: vi.fn(),
  detectiveDangling: vi.fn(),
  detectiveOrphans: vi.fn(),
  detectiveVariables: vi.fn(),
  detectiveDormant: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  vi.mocked(api.detectiveDangling).mockResolvedValue({
    statuses: [
      { status: 'missing', targets: 40, references: 90 },
      { status: 'encrypted', targets: 7, references: 12 },
    ],
    groups: [],
    total: 47,
    offset: 0,
    rows: [],
  } as unknown as api.DanglingReport);
  vi.mocked(api.detectiveOrphans).mockResolvedValue({ groups: [], total: 1234, offset: 0, rows: [] });
  vi.mocked(api.detectiveVariables).mockResolvedValue({
    tables: [],
    rows: [{ flags: [{ kind: 'unread' }] }, { flags: [] }, { flags: [{ kind: 'unread' }, { kind: 'new' }] }],
    removed: [],
    vs: false,
    elapsedMs: 1,
  } as unknown as api.VariablesReport);
  vi.mocked(api.detectiveDormant).mockRejectedValue('index is busy');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderLeads() {
  const client = new QueryClient();
  render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={client}>
        <Leads build={readyBuild} />
      </QueryClientProvider>
    </FluentProvider>,
  );
}

describe('leads', () => {
  test('count one at a time and open the tool that lists them', async () => {
    const text = deferred<api.ServerTextReport>();
    vi.mocked(api.detectiveServerText).mockReturnValue(text.promise);
    renderLeads();
    expect(api.detectiveServerText).toHaveBeenCalledWith('test-build', { noSender: true, templates: false }, 0, 1);
    // the next one waits for the first
    expect(api.detectiveDangling).not.toHaveBeenCalled();
    text.resolve({ lists: [], rows: [], total: 56, labels: 900, earlier: [], elapsedMs: 1 });

    const card = (name: string) => screen.findByRole('group', { name });
    expect(await within(await card('Text nothing sends')).findByText('56')).toBeInTheDocument();
    expect(await within(await card('Links into encrypted files')).findByText('7')).toBeInTheDocument();
    expect(await within(await card('Files nothing uses')).findByText('1,234')).toBeInTheDocument();
    expect(await within(await card('Variables nothing reads')).findByText('2')).toBeInTheDocument();
    expect(await within(await card('Placed but can’t be met yet')).findByText(/Couldn’t count: index is busy/)).toBeInTheDocument();

    fireEvent.click(within(await card('Links into encrypted files')).getByRole('button', { name: 'Show them' }));
    expect(navigate).toHaveBeenCalledWith({
      to: '/detective',
      search: { tool: 'dangling', status: 'encrypted', build: 'test-build' },
    });
  });
});
