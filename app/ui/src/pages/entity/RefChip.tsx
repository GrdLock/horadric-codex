import type { MouseEvent } from 'react';
import { makeStyles, mergeClasses, shorthands, tokens } from '@fluentui/react-components';
import type { RefKind, RefStatus, RefTarget } from '../../api';
import { GHOST_COLOR, groupColor, STATUS_TEXT } from '../../groups';
import { hasRealName, nameOf } from '../../names';

const useStyles = makeStyles({
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    maxWidth: '100%',
    height: '20px',
    padding: '0 8px',
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorSubtleBackground,
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase200,
    lineHeight: '18px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    verticalAlign: 'middle',
    minWidth: 0,
  },
  link: {
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover, ...shorthands.borderColor(tokens.colorNeutralStroke1Hover) },
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  ghost: { ...shorthands.borderStyle('dashed'), color: tokens.colorNeutralForeground3 },
  dot: { width: '8px', height: '8px', borderRadius: '50%', flexShrink: 0 },
  label: { overflow: 'hidden', textOverflow: 'ellipsis' },
  sub: { color: tokens.colorNeutralForeground3, overflow: 'hidden', textOverflow: 'ellipsis' },
  status: {
    color: tokens.colorPaletteDarkOrangeForeground1,
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    flexShrink: 0,
  },
});

/** Tags read from a chip's own name: PTR / cheat files and placeholders ("PH" in the display name). */
export function chipTags(name: string | null, display: string | null): string[] {
  const out: string[] = [];
  if (name && (name.startsWith('PTR_') || name.includes('Cheat'))) out.push('PTR');
  if (display && /(^|[\s[(])PH([\s\]):_-]|$)/.test(display.trim())) out.push('PH');
  return out;
}

export interface RefChipProps {
  kind: RefKind;
  sno: number | null;
  group: string | null;
  name: string | null;
  display: string | null;
  status: RefStatus | null;
  detail?: string | null;
  /** Marker chips: the marker's nID (the chip opens the MarkerSet at it). */
  value?: number | null;
  /** Marker chips: what the marker places, which names the chip ("World_SecretCellar_Door · marker #28"). */
  marker?: RefTarget | null;
  /** Where inside the target to open, when the chip's own fields don't say (null: nowhere). */
  at?: OpenAt | null;
  /** `at` names the row (GameBalance chips) or marker (marker chips) to open the target at. */
  onOpen?: (sno: number, at?: OpenAt) => void;
}

/** Where a reference points inside its target file. */
export interface OpenAt {
  row?: string;
  marker?: number;
}

/** The spot inside the target a chip points at: a GameBalance row or a marker. */
export function openAtOf(p: Pick<RefChipProps, 'kind' | 'name' | 'value'>): OpenAt | undefined {
  if (p.kind === 'gbid' && p.name) return { row: p.name };
  if (p.kind === 'marker' && typeof p.value === 'number') return { marker: p.value };
  return undefined;
}

const KIND_TEXT: Record<RefKind, string> = {
  sno: 'Reference',
  gbid: 'GameBalance row',
  marker: 'Marker',
  handle: 'Handle',
  image: 'Image',
  label: 'String label',
  text: 'Shared string',
};

/** The main text of a chip: what a person would call the target. */
export function chipLabel(p: Pick<RefChipProps, 'kind' | 'sno' | 'name' | 'display' | 'detail' | 'marker'>): string {
  if (p.kind === 'gbid') return p.name ?? p.detail ?? 'GBID';
  if (p.kind === 'marker' && p.marker) return nameOf(p.marker.display, p.marker.name, p.marker.sno);
  if (p.kind === 'label') return p.detail ?? p.name ?? 'label';
  return nameOf(p.display, p.name, p.sno);
}

/** A clickable reference to another file, coloured by its group, with its status when it isn't exported. */
export function RefChip(props: RefChipProps) {
  const styles = useStyles();
  const { kind, sno, group, name, display, status, detail, onOpen, marker, value } = props;
  const at = props.at === undefined ? openAtOf(props) : (props.at ?? undefined);
  const ghost = status !== null && status !== 'ok';
  const label = chipLabel(props);
  let sub = group ?? '';
  if (kind === 'gbid') sub = detail ?? group ?? '';
  else if (kind === 'image') sub = `${name ?? 'texture'} · ${detail ?? ''}`;
  else if (kind === 'label') sub = name ?? '';
  else if (kind === 'marker' && marker)
    sub = `${marker.group ?? ''} · marker #${value ?? '?'} in ${name ?? 'MarkerSet'}`;
  else if (kind === 'marker') sub = `${name ?? 'MarkerSet'} · ${detail ?? ''}`;
  else if (hasRealName(display) && name) sub = `${group ?? ''} · ${name}`;
  const title = [
    KIND_TEXT[kind],
    kind === 'marker' && marker?.name ? `places ${marker.group ?? ''}/${marker.name}` : '',
    group && name ? `${group}/${name}` : (name ?? ''),
    sno !== null ? `SNO ${sno}` : '',
    detail ?? '',
    status ? (STATUS_TEXT[status] ?? status) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const clickable = sno !== null && onOpen !== undefined;
  // lets a guided tour point at the chip for one file
  const tourRow = group && name && kind !== 'label' && kind !== 'image' ? `${group}/${name}` : undefined;
  const open = (event: MouseEvent) => {
    event.stopPropagation();
    if (clickable) {
      if (at) onOpen(sno, at);
      else onOpen(sno);
    }
  };
  const content = (
    <>
      <span className={styles.dot} style={{ backgroundColor: ghost ? GHOST_COLOR : groupColor(kind === 'marker' && marker ? marker.group : group) }} />
      <span className={styles.label}>{label}</span>
      {sub && <span className={styles.sub}>{sub}</span>}
      {ghost && <span className={styles.status}>{STATUS_TEXT[status] ?? status}</span>}
      {kind === 'sno' && chipTags(name, display).map((t) => (
        <span key={t} className={styles.status}>
          {t}
        </span>
      ))}
    </>
  );
  return clickable ? (
    <button
      type="button"
      className={mergeClasses('hc-data', styles.chip, styles.link, ghost && styles.ghost)}
      title={title}
      onClick={open}
      data-tour-row={tourRow}
    >
      {content}
    </button>
  ) : (
    <span className={mergeClasses('hc-data', styles.chip, ghost && styles.ghost)} title={title} data-tour-row={tourRow}>
      {content}
    </span>
  );
}
