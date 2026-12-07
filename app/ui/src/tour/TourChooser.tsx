// "Take the tour": the quick look and the walkthroughs, each with its time, what it teaches, a Done tick, and
// "Carry on from step N" when one was left halfway. A walkthrough's files are checked against the picked build first;
// when the build lacks one (an older build, an encrypted file) its card is disabled and says why.
import {
  Body1,
  Button,
  Caption1,
  Card,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  Spinner,
  Subtitle2,
  tokens,
} from '@fluentui/react-components';
import { CheckmarkCircleFilled } from '@fluentui/react-icons';
import { useQueries } from '@tanstack/react-query';
import { useBuilds } from '../builds';
import { inTauri } from '../tauri';
import { checkTour } from './check';
import { allTours, closeTourChooser, startTour, tourSavedStep, useTourProgress, type Tour } from './tour';

const useStyles = makeStyles({
  surface: { maxWidth: '720px' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '12px', marginTop: '8px' },
  card: { padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '6px' },
  head: { display: 'flex', alignItems: 'center', gap: '6px' },
  title: { flex: '1 1 auto' },
  done: { color: tokens.colorPaletteGreenForeground1, fontSize: '18px' },
  muted: { color: tokens.colorNeutralForeground3 },
  learn: { color: tokens.colorNeutralForeground2, flex: '1 1 auto' },
  why: { color: tokens.colorPaletteRedForeground1 },
  buttons: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '4px' },
});

export function TourChooser() {
  const styles = useStyles();
  const { selected } = useBuilds();
  const progress = useTourProgress();
  const tours = allTours();
  const build = selected && selected.state === 'ready' ? selected : null;
  const desktop = inTauri();
  const checks = useQueries({
    queries: tours.map((t) => ({
      queryKey: ['tourCheck', t.id, build?.id ?? null, build?.indexedAt ?? null],
      queryFn: () => checkTour(t, build!.id),
      enabled: !t.quick && build !== null && desktop,
      staleTime: Infinity,
      retry: false,
    })),
  });

  const reason = (t: Tour, i: number): string | null => {
    if (t.quick) return null;
    if (!desktop) return 'Walkthroughs need the desktop app.';
    if (!build) return 'Pick a build that is ready (Home indexes one).';
    const c = checks[i];
    if (c.isLoading) return null;
    if (c.error) return `Couldn’t check its files: ${String(c.error)}`;
    const missing = c.data?.missing ?? [];
    if (missing.length === 0) return null;
    const first = missing[0];
    return `${build.label} lacks a file it opens: ${first.file} is ${first.why}${missing.length > 1 ? ` (and ${missing.length - 1} more)` : ''}.`;
  };

  const start = (t: Tour, i: number, from = 0) => {
    startTour(t.id, { from, build: build?.id ?? null, files: checks[i].data?.files ?? {} });
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && closeTourChooser()}>
      <DialogSurface className={styles.surface}>
        <DialogBody>
          <DialogTitle>Take a tour</DialogTitle>
          <DialogContent>
            <Body1>
              The quick look shows where things are. The walkthroughs follow a real hunt from a name to what gates it,
              using your own index.
            </Body1>
            <Caption1 block className={styles.muted}>
              Spoiler: the walkthroughs show how these secrets work.
            </Caption1>
            <div className={styles.grid}>
              {tours.map((t, i) => {
                const why = reason(t, i);
                const checking = !t.quick && checks[i].isLoading && build !== null && desktop;
                const saved = t.quick ? null : tourSavedStep(t.id);
                const done = progress.done.includes(t.id);
                const disabled = why !== null || checking;
                return (
                  <Card key={t.id} className={styles.card} aria-label={t.title}>
                    <div className={styles.head}>
                      <Subtitle2 as="h3" className={styles.title}>
                        {t.title}
                      </Subtitle2>
                      {done && <CheckmarkCircleFilled className={styles.done} aria-label="Done" />}
                      <Caption1 className={styles.muted}>{t.minutes} min</Caption1>
                    </div>
                    <Body1 className={styles.learn}>{t.learn}</Body1>
                    {checking && <Spinner size="extra-tiny" label="Checking its files…" labelPosition="after" />}
                    {why && <Caption1 className={styles.why}>{why}</Caption1>}
                    <div className={styles.buttons}>
                      {saved !== null && saved < t.steps.length ? (
                        <>
                          <Button size="small" appearance="primary" disabled={disabled} onClick={() => start(t, i, saved)}>
                            Carry on from step {saved + 1}
                          </Button>
                          <Button size="small" disabled={disabled} onClick={() => start(t, i)}>
                            Start over
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="small"
                          appearance={t.quick ? 'primary' : 'secondary'}
                          disabled={disabled}
                          aria-label={`Start ${t.title}`}
                          onClick={() => start(t, i)}
                        >
                          {done ? 'Again' : 'Start'}
                        </Button>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={closeTourChooser}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
