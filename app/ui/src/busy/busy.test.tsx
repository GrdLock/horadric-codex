import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusyHost, BusyProvider, DELAY_MS, FADE_MS, MIN_MS, useBusyTask, type BusyTask } from './Busy';
import { addActivity, resetActivity, useActivity } from '../activity';
import type { ActivityLine } from '../api';

function Task({ task }: { task: BusyTask | null }) {
  useBusyTask(task);
  return null;
}

function setup(task: BusyTask | null) {
  const view = render(
    <FluentProvider theme={webLightTheme}>
      <BusyProvider>
        <Task task={task} />
        <BusyHost />
      </BusyProvider>
    </FluentProvider>,
  );
  return {
    ...view,
    update: (next: BusyTask | null) =>
      view.rerender(
        <FluentProvider theme={webLightTheme}>
          <BusyProvider>
            <Task task={next} />
            <BusyHost />
          </BusyProvider>
        </FluentProvider>,
      ),
  };
}

function line(seq: number, message: string, source = 'index'): ActivityLine {
  return { seq, at: Date.now(), level: 'info', source, message };
}

describe('busy overlay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetActivity();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('waits before showing, so quick work never flashes it', () => {
    setup({ title: 'Pairing the files of both builds' });
    act(() => vi.advanceTimersByTime(DELAY_MS - 1));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(20));
    expect(screen.getByRole('status')).toHaveTextContent('Pairing the files of both builds');
  });

  it('never appears for work that ends within the delay', () => {
    const view = setup({ title: 'Reading the file' });
    act(() => vi.advanceTimersByTime(DELAY_MS / 2));
    view.update(null);
    act(() => vi.advanceTimersByTime(DELAY_MS * 4));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('stays up for its minimum time once shown, then fades out', () => {
    const view = setup({ title: 'Reading the file' });
    act(() => vi.advanceTimersByTime(DELAY_MS + 20));
    expect(screen.getByRole('status')).toBeInTheDocument();
    view.update(null);
    act(() => vi.advanceTimersByTime(MIN_MS / 2));
    expect(screen.getByRole('status')).toHaveTextContent('Reading the file');
    act(() => vi.advanceTimersByTime(MIN_MS + FADE_MS));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('follows progress updates without restarting the delay', () => {
    const view = setup({ title: 'Indexing Test build', detail: '1 of 10 files', progress: 0.1 });
    act(() => vi.advanceTimersByTime(DELAY_MS - 100));
    view.update({ title: 'Indexing Test build', detail: '5 of 10 files', progress: 0.5 });
    act(() => vi.advanceTimersByTime(120));
    expect(screen.getByRole('status')).toHaveTextContent('5 of 10 files');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  });

  it('offers cancel and background buttons when the task has them', () => {
    const onCancel = vi.fn();
    const onHide = vi.fn();
    setup({ title: 'Indexing Test build', onCancel, onHide });
    act(() => vi.advanceTimersByTime(DELAY_MS + 20));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run in background' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('scrolls the activity log underneath', () => {
    setup({ title: 'Pairing the files of both builds' });
    act(() => vi.advanceTimersByTime(DELAY_MS + 20));
    act(() => addActivity([line(1, 'read both file lists: 10 and 12 files', 'compare')]));
    const log = screen.getByRole('log', { name: 'Activity' });
    expect(log).toHaveTextContent('COMPARE');
    expect(log).toHaveTextContent('read both file lists: 10 and 12 files');
  });
});

describe('activity store', () => {
  beforeEach(() => resetActivity());
  afterEach(() => cleanup());

  function Lines() {
    const lines = useActivity();
    return <div data-testid="lines">{lines.map((l) => l.seq).join(',')}</div>;
  }

  it('keeps lines in order and drops ones it has already seen', () => {
    render(<Lines />);
    act(() => addActivity([line(2, 'b'), line(1, 'a')]));
    act(() => addActivity([line(2, 'b'), line(3, 'c')]));
    expect(screen.getByTestId('lines')).toHaveTextContent('1,2,3');
  });
});
