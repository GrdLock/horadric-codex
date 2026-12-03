import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Markup, plainText } from './markup';

afterEach(cleanup);

// Invented text in the shape of StringList markup.
const TEXT = 'Deals {c_red}50{/c} damage {icon:fire} [SF_1] {if:Male}he{else}she{/if} {payload:x}';

describe('string markup', () => {
  test('renders colours, icons, conditions and other tokens', () => {
    const { container } = render(<Markup text={TEXT} />);
    expect(screen.getByText('50')).toHaveStyle({ color: '#e05555' });
    expect(screen.getByText('◆ fire')).toBeInTheDocument();
    expect(screen.getByText('[SF_1]')).toBeInTheDocument();
    expect(screen.getByText('if')).toHaveAttribute('title', '{if:Male}');
    expect(screen.getByText('else')).toBeInTheDocument();
    expect(screen.getByText('end if')).toBeInTheDocument();
    expect(screen.getByText('{payload:x}')).toBeInTheDocument();
    expect(container.textContent).toContain('damage');
  });

  test('closes colours left open and ignores a stray closer', () => {
    const { container } = render(<Markup text="{c_gold}open {/c}{/c} done" />);
    expect(screen.getByText('open')).toHaveStyle({ color: '#c9a227' });
    expect(container.textContent).toBe('open  done');
  });

  test('ITEM tokens become links when they can be opened', () => {
    const onItem = vi.fn();
    render(<Markup text="Bring the {ITEM:Test_Thing} here" onItem={onItem} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test_Thing' }));
    expect(onItem).toHaveBeenCalledWith('Test_Thing');
  });

  test('raw mode shows the text unchanged', () => {
    const { container } = render(<Markup text={TEXT} raw />);
    expect(container.textContent).toBe(TEXT);
  });
});

describe('plain text', () => {
  test('drops icons and colour tags, keeps other tokens', () => {
    expect(plainText('{icon:Test_Icon,2.5}Better {c_gold}Together{/c}')).toBe('Better Together');
    expect(plainText('Deal {s1} damage')).toBe('Deal {s1} damage');
  });
});
