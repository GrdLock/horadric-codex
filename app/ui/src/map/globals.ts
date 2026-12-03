// Global markers on the map: the text of their tooltips, which of them fall in an area, and the zone set
// that holds them (so a link can turn it on).
import type { OverviewMarker } from './api';

/** What each condition role means on a global marker. */
export const CONDITION_ROLE_TEXT: Record<string, string> = {
  enabled: 'Enabled when',
  visible: 'Visible when',
  usable: 'Usable when',
};

/** "#3123 · Portal" and the marker's names, one fact per line. */
export function markerTip(m: OverviewMarker): string {
  const lines = [`#${m.index ?? '?'}  ·  ${m.data ?? 'marker'}`];
  lines.push(m.name ?? (m.actor !== null ? `Actor ${m.actor}` : 'No actor'));
  if (m.setName) lines.push(`Set: ${m.setName}`);
  if (m.destWorld !== null) lines.push(`Leads to: ${m.destName ?? m.destWorld}`);
  for (const c of m.conditions ?? []) lines.push(`${CONDITION_ROLE_TEXT[c.role] ?? c.role}: ${c.name ?? c.sno}`);
  return lines.join('\n');
}

/** The markers inside x0, y0, x1, y1. */
export function markersIn(markers: OverviewMarker[], [x0, y0, x1, y1]: [number, number, number, number]): OverviewMarker[] {
  return markers.filter((m) => m.p[0] >= x0 && m.p[0] <= x1 && m.p[1] >= y0 && m.p[1] <= y1);
}

/** Markers standing on the same spot as `m` (within half a metre across), `m` included, in number order. */
export function stackAt(markers: OverviewMarker[], m: OverviewMarker): OverviewMarker[] {
  return markers
    .filter((o) => Math.abs(o.p[0] - m.p[0]) <= 0.5 && Math.abs(o.p[1] - m.p[1]) <= 0.5)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
}

/** The area tag of the zone set a marker sits in ("zone:<set name>"), when it names one. */
export function zoneKeyOf(setName: string | null | undefined): string | undefined {
  return setName ? `zone:${setName}` : undefined;
}
