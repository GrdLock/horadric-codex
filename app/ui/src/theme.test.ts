// Light and Dark use the red ramp with gold text accents; every text and icon colour must still read (4.5:1) and the
// red marks must stand out (3:1, WCAG's bar for non-text parts).
import { describe, expect, test } from 'vitest';
import type { Theme } from '@fluentui/react-components';
import { darkTheme, lightTheme } from './theme';

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4]
    .map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = [
  'colorBrandForeground1',
  'colorBrandForeground2',
  'colorBrandForeground2Hover',
  'colorBrandForegroundLink',
  'colorBrandForegroundLinkHover',
  'colorBrandForegroundLinkPressed',
  'colorBrandForegroundLinkSelected',
  'colorNeutralForeground2BrandHover',
  'colorNeutralForeground2BrandPressed',
  'colorNeutralForeground2BrandSelected',
  'colorNeutralForeground3BrandHover',
  'colorNeutralForeground3BrandSelected',
] as const;

const MARKS = ['colorCompoundBrandForeground1', 'colorCompoundBrandStroke', 'colorCompoundBrandBackground', 'colorBrandStroke1', 'colorNeutralStrokeAccessibleSelected'] as const;

const backgrounds = (t: Theme) => [
  t.colorNeutralBackground1,
  t.colorNeutralBackground2,
  t.colorNeutralBackground3,
  t.colorNeutralBackground1Hover,
];

describe.each([
  ['Light', lightTheme],
  ['Dark', darkTheme],
])('%s theme accent', (_, theme) => {
  test('is red, not Fluent blue', () => {
    expect(theme.colorBrandBackground.toLowerCase()).toMatch(/^#[789ab]/);
    expect(theme.colorBrandBackground).not.toBe('#0f6cbd');
  });

  test('text and icon colours reach 4.5:1 on every neutral background', () => {
    for (const key of TEXT)
      for (const bg of backgrounds(theme)) expect(contrast(theme[key], bg), `${key} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  test('the red of selected icons reaches 4.5:1 at rest (3:1 on the hover fill, like the other marks)', () => {
    for (const bg of backgrounds(theme).slice(0, 3))
      expect(contrast(theme.colorCompoundBrandForeground1, bg), bg).toBeGreaterThanOrEqual(4.5);
  });

  test('the red marks reach 3:1', () => {
    for (const key of MARKS)
      for (const bg of backgrounds(theme)) expect(contrast(theme[key], bg), `${key} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  test('text on primary buttons and on checked boxes reads', () => {
    expect(contrast(theme.colorNeutralForegroundOnBrand, theme.colorBrandBackground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.colorNeutralForegroundOnBrand, theme.colorBrandBackgroundHover)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.colorNeutralForegroundInverted, theme.colorCompoundBrandBackground)).toBeGreaterThanOrEqual(3);
  });
});
