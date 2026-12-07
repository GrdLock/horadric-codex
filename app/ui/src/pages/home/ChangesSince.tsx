// Home: what changed in the selected build since another one, with the busiest groups.
import { useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Dropdown,
  makeStyles,
  Option,
  Spinner,
  Subtitle2,
  tokens,
} from '@fluentui/react-components';
import { BranchCompareRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { compareSummary, type BuildRow } from '../../api';
import { isSearchable, useBuilds } from '../../builds';
import { formatCount } from '../../format';
import { groupColor } from '../../groups';
import { COMPARE_BASE_KEY, compareBuilds, readCompareBase, type CompareSearch } from '../ComparePage';

const GROUPS_SHOWN = 18;

const useStyles = makeStyles({
  section: { marginTop: '32px', maxWidth: '1200px' },
  head: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px', flexWrap: 'wrap' },
  picker: { minWidth: '180px' },
  muted: { color: tokens.colorNeutralForeground3 },
  totals: { display: 'flex', gap: '20px', flexWrap: 'wrap', marginBottom: '10px' },
  total: { display: 'flex', alignItems: 'baseline', gap: '6px' },
  value: { fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold },
  groups: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '2px 16px' },
  group: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '3px 6px',
    border: 'none',
    background: 'none',
    color: tokens.colorNeutralForeground1,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    borderRadius: tokens.borderRadiusMedium,
    minWidth: 0,
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  name: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dot: { width: '9px', height: '9px', borderRadius: '50%', flexShrink: 0 },
  add: { color: tokens.colorPaletteGreenForeground2 },
  del: { color: tokens.colorPaletteRedForeground2 },
  chg: { color: tokens.colorBrandForeground1 },
});

/** Whether Changes since has something to show for `build`: it is searchable and another searchable build exists. */
export function changesShown(build: BuildRow, builds: BuildRow[]): boolean {
  return isSearchable(build) && builds.some((b) => isSearchable(b) && b.id !== build.id);
}

export function ChangesSince({ build }: { build: BuildRow }) {
  const styles = useStyles();
  const navigate = useNavigate();
  const { builds } = useBuilds();
  const others = builds.filter((b) => isSearchable(b) && b.id !== build.id);
  const [picked, setPicked] = useState<string | null>(readCompareBase);
  const base = picked && others.some((o) => o.id === picked) ? picked : others[0]?.id;
  const usable = isSearchable(build) && base !== undefined;
  // Always diff older → newer, whichever of the two is selected.
  const buildIsOlder = compareBuilds(others.find((o) => o.id === base), build) > 0;
  const [a, b] = buildIsOlder ? [build.id, base] : [base, build.id];
  const { data, isLoading, error } = useQuery({
    queryKey: ['compareSummary', a, b],
    queryFn: () => compareSummary(a!, b!),
    enabled: usable,
  });
  if (!usable) return null;

  const open = (extra: Partial<CompareSearch> = {}) => void navigate({ to: '/compare', search: { a, b, ...extra } });
  const judged = (data?.groups ?? []).filter((g) => !g.art);
  const sum = (pick: (g: (typeof judged)[number]) => number) => judged.reduce((n, g) => n + pick(g), 0);
  const busiest = judged
    .map((g) => ({ g, n: g.added + g.removed + g.real }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n)
    .slice(0, GROUPS_SHOWN);

  return (
    <section className={styles.section}>
      <div className={styles.head}>
        <Subtitle2>{buildIsOlder ? `Changes from ${build.label} to` : `Changes in ${build.label} since`}</Subtitle2>
        <Dropdown
          size="small"
          className={styles.picker}
          aria-label="Compare with"
          value={others.find((o) => o.id === base)?.label ?? ''}
          selectedOptions={base ? [base] : []}
          onOptionSelect={(_, d) => {
            if (!d.optionValue) return;
            setPicked(d.optionValue);
            try {
              localStorage.setItem(COMPARE_BASE_KEY, d.optionValue);
            } catch {
              // Not remembered when storage is unavailable.
            }
          }}
        >
          {others.map((o) => (
            <Option key={o.id} value={o.id}>
              {o.label}
            </Option>
          ))}
        </Dropdown>
        <Button size="small" appearance="subtle" icon={<BranchCompareRegular />} onClick={() => open()}>
          Open Compare
        </Button>
      </div>
      {isLoading && <Spinner size="tiny" label="Pairing files…" labelPosition="after" />}
      {error && <Body1 className={styles.muted}>{String(error)}</Body1>}
      {data && (
        <>
          <div className={styles.totals}>
            <span className={styles.total}>
              <span className={styles.value}>{formatCount(sum((g) => g.added))}</span>
              <Caption1>added</Caption1>
            </span>
            <span className={styles.total}>
              <span className={styles.value}>{formatCount(sum((g) => g.removed))}</span>
              <Caption1>removed</Caption1>
            </span>
            <span className={styles.total}>
              <span className={styles.value}>{formatCount(sum((g) => g.real))}</span>
              <Caption1>with real changes</Caption1>
            </span>
            <span className={styles.total}>
              <span className={styles.value}>{formatCount(sum((g) => g.noise + g.same))}</span>
              <Caption1>format only</Caption1>
            </span>
            {data.totals.pending > 0 && (
              <Caption1 className={styles.muted}>
                {formatCount(data.totals.pending)} modified files not diffed yet (start it on the Compare page)
              </Caption1>
            )}
          </div>
          <div className={styles.groups}>
            {busiest.map(({ g }) => (
              <button
                key={g.grp}
                type="button"
                className={styles.group}
                onClick={() => open({ group: g.group, view: g.real > 0 ? 'real' : g.added > 0 ? 'added' : 'removed' })}
              >
                <span className={styles.dot} style={{ backgroundColor: groupColor(g.group) }} />
                <Body1 className={styles.name}>{g.group}</Body1>
                {g.added > 0 && <Caption1 className={styles.add}>+{formatCount(g.added)}</Caption1>}
                {g.removed > 0 && <Caption1 className={styles.del}>−{formatCount(g.removed)}</Caption1>}
                {g.real > 0 && <Caption1 className={styles.chg}>~{formatCount(g.real)}</Caption1>}
              </button>
            ))}
          </div>
          <Caption1 className={styles.muted}>
            + added · − removed · ~ files with real changes. Art and audio groups are left out here.
          </Caption1>
        </>
      )}
    </section>
  );
}
