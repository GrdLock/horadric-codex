// The enum name editor with invented names (no game content).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as api from '../api';
import { readyBuild } from '../test/fixtures';
import { EnumEditor } from './settings/EnumEditor';

vi.mock('../tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tauri')>()),
  inTauri: () => true,
}));

vi.mock('../builds', () => ({
  useBuilds: () => ({ selected: readyBuild }),
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  enumTable: vi.fn(),
  setEnumName: vi.fn(),
}));

function renderEditor() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={client}>
        <EnumEditor />
      </QueryClientProvider>
    </FluentProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.enumTable).mockResolvedValue([
    {
      key: 'eTestTier',
      values: [
        { value: 1, current: { name: 'Bronze', confidence: 'high', note: null, source: 'seed' }, base: null },
        { value: 2, current: { name: 'Silver', confidence: 'low', note: 'seen twice', source: 'seed' }, base: null },
        {
          value: 3,
          current: { name: 'My gold', confidence: null, note: null, source: 'user' },
          base: { name: 'Gold', confidence: 'medium', note: null, source: 'seed' },
        },
      ],
    },
    { key: 'eTestGizmo', values: [{ value: 0, current: { name: 'Door', confidence: null, note: null, source: 'export' }, base: null }] },
  ]);
  vi.mocked(api.setEnumName).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('enum names', () => {
  test('lists names with their source and lets you rename and reset', async () => {
    renderEditor();
    expect(await screen.findByText('Bronze')).toBeInTheDocument();
    expect(api.enumTable).toHaveBeenCalledWith('test-build');
    expect(screen.getByText('inferred · low')).toBeInTheDocument();
    expect(screen.getByText('seen twice')).toBeInTheDocument();
    expect(screen.getByText(/was “Gold”/)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[1]);
    const input = screen.getByRole('textbox', { name: 'Name for eTestTier 2' });
    fireEvent.change(input, { target: { value: 'Silver (checked)' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.setEnumName).toHaveBeenCalledWith('eTestTier', 2, 'Silver (checked)'));

    fireEvent.click(screen.getByRole('button', { name: 'Back to “Gold”' }));
    await waitFor(() => expect(api.setEnumName).toHaveBeenCalledWith('eTestTier', 3, null));
  });

  test('finds enums by name and names a value that has none yet', async () => {
    renderEditor();
    await screen.findByText('Bronze');
    fireEvent.change(screen.getByPlaceholderText('Enum or name'), { target: { value: 'door' } });
    expect(await screen.findByText('Door')).toBeInTheDocument();
    expect(screen.queryByText('Bronze')).not.toBeInTheDocument();

    const [keyInput, valueInput, nameInput] = [
      screen.getByPlaceholderText('eTestGizmo'),
      screen.getByRole('spinbutton'),
      screen.getAllByRole('textbox').at(-1) as HTMLElement,
    ];
    fireEvent.change(keyInput, { target: { value: 'eTestQualifier' } });
    fireEvent.change(valueInput, { target: { value: '2' } });
    fireEvent.change(nameInput, { target: { value: 'Everyone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(api.setEnumName).toHaveBeenCalledWith('eTestQualifier', 2, 'Everyone'));
  });
});
