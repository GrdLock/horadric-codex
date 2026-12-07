// The community crest outside Grimoire: the same art as Grimoire's frame crest, read from its one file
// (assets/community/community-crest.svg), drawn inline so it takes the theme's colours. Grimoire draws it from the
// file as it is (grimoire.css). The crest is original art drawn for this project, not taken from, or modelled on,
// any game artwork.
import crestSource from '../../../../assets/community/community-crest.svg?raw';

/**
 * The crest's three colours and what each becomes: the gold outline (the text colour, so the page picks it), the
 * dark fill that hides the frame line behind the horns and head, and the grey side lines. Each falls back to the
 * colour in the file.
 */
const ROLES: Record<string, string> = {
  '#c8a45c': 'currentColor',
  '#111313': 'var(--hc-crest-fill, #111313)',
  '#566060': 'var(--hc-crest-line, #566060)',
};

/**
 * The crest as inline SVG markup with its colours swapped for the roles above (as a style, since SVG attributes
 * can't read CSS variables). Its comment, metadata and fixed size are dropped; it fills the box it sits in.
 */
export function crestMarkup(svg: string = crestSource): string {
  return svg
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<metadata>[\s\S]*?<\/metadata>/g, '')
    .replace(/<(svg|path|circle)\b[^>]*>/g, (tag) => {
      const styles: string[] = [];
      const out = tag.replace(/\s(fill|stroke)="(#[0-9a-fA-F]{6})"/g, (whole, prop: string, colour: string) => {
        const role = ROLES[colour.toLowerCase()];
        if (!role) return whole;
        styles.push(`${prop}:${role}`);
        return '';
      });
      const sized = tag.startsWith('<svg') ? out.replace(/\s(width|height)="[^"]*"/g, '') : out;
      if (!styles.length) return sized;
      return sized.replace(/^<(\w+)/, `<$1 style="${styles.join(';')}"`);
    })
    .trim();
}

const CREST = crestMarkup();

/** Width ÷ height of the crest, from its view box. */
export const CREST_RATIO = (() => {
  const box = /viewBox="([^"]+)"/.exec(crestSource)?.[1].split(/[\s,]+/).map(Number) ?? [0, 0, 220, 74];
  return (box[2] ?? 220) / (box[3] ?? 74);
})();

/** The crest, decorative, filling its box; colour it with `color`, `--hc-crest-fill` and `--hc-crest-line`. */
export function CommunityCrest({ className }: { className?: string }) {
  return <span className={className} aria-hidden="true" data-community-crest="" dangerouslySetInnerHTML={{ __html: CREST }} />;
}
