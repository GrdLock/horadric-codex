// A file across every indexed build, oldest first: where it exists in each build and what changed between
// neighbouring builds, with the real field changes inline and noise behind a toggle.
import { Fragment, useState } from 'react';
import { Badge, Body1, Caption1, makeStyles, Spinner, Subtitle2, Switch, tokens } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { entityHistory, type AreaPlace, type HistoryPresence, type HistoryStatus, type HistoryStep } from '../../api';
import { AreaHistoryView } from './AreaHistoryView';
import { formatCount } from '../../format';
import { DiffRowList, TextChanges } from '../compare/ChangeDetail';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '10px', overflow: 'auto', minHeight: 0, paddingRight: '4px' },
  bar: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground3 },
  build: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
    padding: '8px 12px',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorSubtleBackground,
  },
  current: { boxShadow: `inset 3px 0 0 ${tokens.colorBrandStroke1}` },
  label: { fontWeight: tokens.fontWeightSemibold },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  step: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    marginLeft: '18px',
    paddingLeft: '16px',
    paddingTop: '4px',
    paddingBottom: '4px',
    borderLeft: `2px solid ${tokens.colorNeutralStroke2}`,
  },
  stepHead: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
});

const STATUS: Record<HistoryStatus, { text: string; color: 'success' | 'danger' | 'warning' | 'informative' | 'subtle' | 'brand' }> = {
  added: { text: 'added', color: 'success' },
  removed: { text: 'removed', color: 'danger' },
  changed: { text: 'changed', color: 'brand' },
  noise: { text: 'noise only', color: 'subtle' },
  formatOnly: { text: 'format only', color: 'subtle' },
  same: { text: 'unchanged', color: 'subtle' },
  renamed: { text: 'renamed', color: 'warning' },
  encrypted: { text: 'encrypted', color: 'danger' },
  unlocked: { text: 'unlocked', color: 'success' },
  none: { text: 'no file in either', color: 'subtle' },
};

const STATE_TEXT: Record<HistoryPresence['state'], string> = {
  file: 'file',
  encrypted: 'encrypted',
  notExported: 'in the TOC, not exported',
  absent: 'not in this build',
};

function BuildCard({ p, current }: { p: HistoryPresence; current: boolean }) {
  const styles = useStyles();
  return (
    <div className={current ? `${styles.build} ${styles.current}` : styles.build}>
      <span className={styles.label}>{p.label}</span>
      {p.version && <Caption1 className={styles.muted}>{p.version}</Caption1>}
      <Badge size="small" appearance="outline" color={p.state === 'file' ? 'informative' : p.state === 'encrypted' ? 'danger' : 'subtle'}>
        {STATE_TEXT[p.state]}
      </Badge>
      {p.name && (
        <span className={styles.mono}>
          {p.group}/{p.name}
          {p.sno !== null ? ` (${p.sno})` : ''}
        </span>
      )}
      {p.key && <Caption1 className={styles.muted}>key {p.key}</Caption1>}
      {p.snapshotOnly && <Caption1 className={styles.muted}>read from its snapshot</Caption1>}
      {current && <Caption1 className={styles.muted}>(open build)</Caption1>}
    </div>
  );
}

function StepView({ step, showNoise, title }: { step: HistoryStep; showNoise: boolean; title: string }) {
  const styles = useStyles();
  const st = STATUS[step.status];
  const real = step.total - step.noise;
  const rows = showNoise ? step.rows : step.rows.filter((r) => !r.noise);
  return (
    <div className={styles.step} aria-label={`${title}: ${st.text}`}>
      <div className={styles.stepHead}>
        <Badge appearance="tint" color={st.color}>
          {st.text}
        </Badge>
        {step.renamedFrom && <Caption1 className={styles.muted}>was {step.renamedFrom}</Caption1>}
        {step.total > 0 && (
          <Caption1 className={styles.muted}>
            {formatCount(real)} real change{real === 1 ? '' : 's'}
            {step.noise > 0 ? ` · ${formatCount(step.noise)} noise` : ''}
          </Caption1>
        )}
      </div>
      {step.error && <Caption1>{step.error}</Caption1>}
      {rows.length > 0 && <DiffRowList rows={rows} />}
      {step.truncated && (
        <Caption1 className={styles.muted}>
          Showing the first {formatCount(step.rows.length)} of {formatCount(step.total)} changes.
        </Caption1>
      )}
      {step.strings && <TextChanges changes={step.strings.changes} unchanged={step.strings.unchanged} title={title} />}
    </div>
  );
}

export function HistoryView({ buildId, sno, name, area }: { buildId: string; sno: number; name: string; area?: AreaPlace }) {
  const styles = useStyles();
  const [showNoise, setShowNoise] = useState(false);
  const [showSame, setShowSame] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ['history', sno],
    queryFn: () => entityHistory(sno),
  });
  if (isLoading) return <Spinner size="small" label="Reading every build…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data) return null;
  if (data.builds.length < 2)
    return (
      <Body1 className={styles.muted}>
        Only one build is indexed. Index another build (an older patch, a PTR) to see how this file changed.
      </Body1>
    );
  const noise = data.steps.reduce((n, s) => n + s.rows.filter((r) => r.noise).length, 0);
  const quiet = (s: HistoryStep) => s.status === 'same' || s.status === 'none';
  return (
    <div className={styles.wrap}>
      <div className={styles.bar} data-help="entity-history-bar" data-tour="history">
        <Subtitle2>History</Subtitle2>
        <Caption1 className={styles.muted}>{formatCount(data.builds.length)} indexed builds, oldest first</Caption1>
        <Switch checked={showNoise} onChange={(_, d) => setShowNoise(d.checked)} label={`Show noise (${formatCount(noise)})`} />
        <Switch checked={showSame} onChange={(_, d) => setShowSame(d.checked)} label="Show unchanged steps" />
      </div>
      {area && <AreaHistoryView buildId={buildId} place={area} />}
      {area && <Subtitle2>The file's fields</Subtitle2>}
      {data.builds.map((p, i) => {
        const step = i > 0 ? data.steps[i - 1] : undefined;
        return (
          <Fragment key={p.build}>
            {step && (showSame || !quiet(step)) && (
              <StepView step={step} showNoise={showNoise} title={`${name}: ${data.builds[i - 1].label} → ${p.label}`} />
            )}
            <BuildCard p={p} current={p.build === buildId} />
          </Fragment>
        );
      })}
    </div>
  );
}
