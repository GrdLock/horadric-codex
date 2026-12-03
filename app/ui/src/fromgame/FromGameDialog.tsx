// "Build JSON from your install": the disclaimer first (until the current text is accepted), then the install and the
// d4data folder whose definitions match it, then a new or empty output folder. The game must be closed; the run screen
// says so again every time.
import { useEffect, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Link,
  makeStyles,
  MessageBar,
  MessageBarBody,
  ProgressBar,
  Radio,
  RadioGroup,
  Spinner,
  tokens,
} from '@fluentui/react-components';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { pickFolder } from '../api';
import { formatBytes } from '../format';
import {
  fromgameAccept,
  fromgameCancel,
  fromgameCheck,
  fromgameDefsCandidates,
  fromgameDisclaimer,
  fromgameInstalls,
  fromgameJob,
  fromgameOpenEula,
  fromgameStart,
  fromgameTarget,
  jsonFolderOf,
  onFromGameEvent,
  progressText,
  type CloneTarget,
  type FromGameEvent,
  type Progress,
  type Summary,
} from './api';
import { DISCLAIMER, DISCLAIMER_VERSION, EULA_URL } from './disclaimer';

type Step =
  | { name: 'disclaimer' }
  | { name: 'setup' }
  | { name: 'confirm'; target: CloneTarget }
  | { name: 'running'; folder: string; progress: Progress | null }
  | { name: 'done'; folder: string; summary: Summary }
  | { name: 'failed'; message: string; cancelled: boolean };

/** How many of these dialogs are open; the Shell's watcher toasts results only when none is. */
let openDialogs = 0;
export function fromGameDialogOpen(): boolean {
  return openDialogs > 0;
}

const useStyles = makeStyles({
  content: { display: 'flex', flexDirection: 'column', gap: '12px' },
  path: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, wordBreak: 'break-all' },
  muted: { color: tokens.colorNeutralForeground3 },
  list: { margin: 0, paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '6px' },
  row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  nowrap: { whiteSpace: 'nowrap', minWidth: 'max-content' },
});

function minutes(seconds: number): string {
  return seconds < 90 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`;
}

export function FromGameDialog({
  open,
  onOpenChange,
  onGetD4data,
  onAddBuild,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The disclaimer's "Get d4data" choice: close this and open the d4data download instead. */
  onGetD4data: () => void;
  /** After a run: add its JSON folder as a build. */
  onAddBuild?: (jsonFolder: string) => void;
}) {
  const styles = useStyles();
  const client = useQueryClient();
  const [step, setStep] = useState<Step>({ name: 'setup' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [install, setInstall] = useState('');
  const [defs, setDefs] = useState('');
  const [extraInstalls, setExtraInstalls] = useState<string[]>([]);
  const [extraDefs, setExtraDefs] = useState<string[]>([]);

  const accepted = useQuery({ queryKey: ['fromgameDisclaimer'], queryFn: fromgameDisclaimer, enabled: open });
  const installs = useQuery({ queryKey: ['fromgameInstalls'], queryFn: fromgameInstalls, enabled: open });
  const candidates = useQuery({ queryKey: ['fromgameDefs'], queryFn: fromgameDefsCandidates, enabled: open });
  const check = useQuery({
    queryKey: ['fromgameCheck', install, defs],
    queryFn: () => fromgameCheck(install, defs),
    enabled: open && step.name === 'setup' && accepted.data === DISCLAIMER_VERSION && (!!install || !!defs),
  });

  const installOptions = [
    ...(installs.data ?? []).filter((i) => !i.error).map((i) => ({ path: i.path, version: i.version })),
    ...extraInstalls.map((path) => ({ path, version: null as string | null })),
  ];
  const defsOptions = [...(candidates.data ?? []), ...extraDefs];

  // first open: the disclaimer when the current text isn't accepted yet; preselect the first install and d4data folder
  useEffect(() => {
    if (!open || accepted.isLoading) return;
    setStep((s) =>
      s.name === 'setup' && accepted.data !== DISCLAIMER_VERSION ? { name: 'disclaimer' } : s,
    );
  }, [open, accepted.isLoading, accepted.data]);
  useEffect(() => {
    if (!install && installOptions.length > 0) setInstall(installOptions[0].path);
  }, [install, installOptions]);
  useEffect(() => {
    if (!defs && defsOptions.length > 0) setDefs(defsOptions[0]);
  }, [defs, defsOptions]);

  // a run that's already going when the dialog opens, and every run's events
  useEffect(() => {
    if (!open) return;
    openDialogs += 1;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void fromgameJob().then((job) => {
      if (disposed) return;
      if (job) setStep({ name: 'running', folder: job.folder, progress: job.progress });
      else setStep((s) => (s.name === 'running' ? { name: 'setup' } : s));
    });
    void onFromGameEvent((event: FromGameEvent) => {
      if (event.type === 'progress') setStep({ name: 'running', folder: event.folder, progress: event.progress });
      else if (event.type === 'done') setStep({ name: 'done', folder: event.folder, summary: event.summary });
      else setStep({ name: 'failed', message: event.message, cancelled: event.cancelled });
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      openDialogs -= 1;
      disposed = true;
      unlisten?.();
    };
  }, [open]);

  const close = () => {
    onOpenChange(false);
    if (step.name !== 'running') {
      setStep({ name: 'setup' });
      setError(null);
      setTicked(false);
    }
  };

  const getD4data = () => {
    close();
    onGetD4data();
  };

  const run = async (work: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const accept = () =>
    run(async () => {
      await fromgameAccept(DISCLAIMER_VERSION);
      await client.invalidateQueries({ queryKey: ['fromgameDisclaimer'] });
      setStep({ name: 'setup' });
    });

  const browse = (add: (p: string) => void) =>
    run(async () => {
      const picked = await pickFolder();
      if (picked) add(picked);
    });

  const chooseOutput = () =>
    run(async () => {
      const picked = await pickFolder();
      if (!picked) return;
      setStep({ name: 'confirm', target: await fromgameTarget(picked, install) });
    });

  const start = (target: CloneTarget) =>
    run(async () => {
      const folder = await fromgameStart({ install, defs, folder: target.folder, disclaimer: DISCLAIMER_VERSION });
      setStep({ name: 'running', folder, progress: null });
    });

  const copyLink = () => {
    void navigator.clipboard
      ?.writeText(EULA_URL)
      .then(() => setCopied(true))
      .catch(() => undefined);
  };

  const keepClosed = (
    <MessageBar intent="warning">
      <MessageBarBody>{DISCLAIMER.keepClosed}</MessageBarBody>
    </MessageBar>
  );

  let title = 'Build JSON from your install';
  let body: React.ReactNode = null;
  let actions: React.ReactNode = null;

  if (step.name === 'disclaimer') {
    title = DISCLAIMER.title;
    body = (
      <>
        <Body1>{DISCLAIMER.intro}</Body1>
        <ul className={styles.list}>
          <li>
            <Body1>{DISCLAIMER.keepClosed}</Body1>
          </li>
          <li>
            <Body1>
              {DISCLAIMER.recommend[0]}
              <Link onClick={getD4data}>{DISCLAIMER.recommend[1]}</Link>
              {DISCLAIMER.recommend[2]}
            </Body1>
          </li>
          <li>
            <Body1>
              {DISCLAIMER.property[0]}
              <Link onClick={() => void fromgameOpenEula().catch((e: unknown) => setError(String(e)))}>
                {DISCLAIMER.property[1]}
              </Link>
              {DISCLAIMER.property[2]}
            </Body1>
          </li>
        </ul>
        <div className={styles.row}>
          <Caption1 className={styles.path}>{EULA_URL}</Caption1>
          <Button size="small" onClick={copyLink}>
            {copied ? 'Copied' : 'Copy link'}
          </Button>
        </div>
        <Checkbox
          checked={ticked}
          onChange={(_, d) => setTicked(d.checked === true)}
          label={DISCLAIMER.accept}
        />
      </>
    );
    actions = (
      <>
        <Button className={styles.nowrap} onClick={getD4data}>
          Get d4data instead
        </Button>
        <Button onClick={close}>Cancel</Button>
        <Button appearance="primary" disabled={!ticked || busy} onClick={() => void accept()}>
          Continue
        </Button>
      </>
    );
  } else if (step.name === 'running') {
    title = 'Building JSON';
    const p = step.progress;
    body = (
      <>
        {keepClosed}
        <Body1>
          Writing into <span className={styles.path}>{step.folder}</span>
        </Body1>
        <ProgressBar value={p && p.total > 0 ? p.done / p.total : undefined} thickness="large" />
        <Caption1 aria-live="polite">{p ? progressText(p) : 'Opening the install…'}</Caption1>
        <Caption1 className={styles.muted}>
          You can close this window; the run keeps going and this shows it again when you come back. Stopping removes
          the files it wrote.
        </Caption1>
      </>
    );
    actions = (
      <>
        <Button onClick={() => void fromgameCancel()}>Stop</Button>
        <Button appearance="primary" onClick={() => onOpenChange(false)}>
          Hide
        </Button>
      </>
    );
  } else if (step.name === 'done') {
    const s = step.summary;
    title = 'JSON is ready';
    body = (
      <>
        <Body1>
          Wrote {s.files.toLocaleString('en-US')} files from {s.version} in {minutes(s.seconds)}.
          {s.encrypted > 0 && ` ${s.encrypted.toLocaleString('en-US')} encrypted files were skipped (never decrypted).`}
        </Body1>
        <Caption1 className={styles.path}>{s.out}</Caption1>
        {s.warnings.map((w) => (
          <MessageBar key={w} intent="warning">
            <MessageBarBody>{w}</MessageBarBody>
          </MessageBar>
        ))}
      </>
    );
    actions = (
      <>
        <Button onClick={close}>Close</Button>
        {onAddBuild && (
          <Button
            appearance="primary"
            onClick={() => {
              const folder = jsonFolderOf(s.out);
              close();
              onAddBuild(folder);
            }}
          >
            Add as a build…
          </Button>
        )}
      </>
    );
  } else if (step.name === 'failed') {
    title = step.cancelled ? 'Stopped' : 'That didn’t work';
    body = (
      <MessageBar intent={step.cancelled ? 'info' : 'error'}>
        <MessageBarBody>{step.message}</MessageBarBody>
      </MessageBar>
    );
    actions = (
      <>
        <Button onClick={close}>Close</Button>
        <Button appearance="primary" onClick={() => setStep({ name: 'setup' })}>
          Start again
        </Button>
      </>
    );
  } else if (step.name === 'confirm') {
    const t = step.target;
    const short = t.freeBytes !== null && t.freeBytes < t.neededBytes;
    body = (
      <>
        <Body1>The JSON (about 20 GB, some 880,000 files) goes into:</Body1>
        <div className={styles.path}>{t.folder}</div>
        <Body1>Free on that drive: {t.freeBytes !== null ? formatBytes(t.freeBytes) : 'unknown'}.</Body1>
        {short && (
          <MessageBar intent="error">
            <MessageBarBody>Not enough free space: the JSON needs about {formatBytes(t.neededBytes)}.</MessageBarBody>
          </MessageBar>
        )}
        {keepClosed}
        <Caption1 className={styles.muted}>
          The install is only read. It takes several minutes; writing that many files is slowed down by antivirus
          scanning.
        </Caption1>
      </>
    );
    actions = (
      <>
        <Button onClick={() => setStep({ name: 'setup' })}>Back</Button>
        <Button appearance="primary" disabled={busy || short} onClick={() => void start(t)}>
          Build JSON
        </Button>
      </>
    );
  } else if (accepted.isLoading || accepted.data !== DISCLAIMER_VERSION) {
    // the disclaimer comes first; until we know whether it's accepted, show nothing that could start a run
    body = <Spinner size="small" label="Loading…" />;
    actions = <Button onClick={close}>Cancel</Button>;
  } else {
    const c = check.data;
    const mismatch =
      c?.installVersion && c.defsVersion && c.installVersion !== c.defsVersion
        ? `The d4data folder’s definitions are for ${c.defsVersion}, the install is ${c.installVersion}. Files whose layout changed will fail to parse; update your d4data folder for this patch first.`
        : null;
    const ready = !!c && !!c.installVersion && !!c.defsFolder && !c.gameRunning;
    body = (
      <>
        <Body1>
          Reads the game files from your install (read-only; encrypted files are skipped, never decrypted) and decodes
          them with the definitions from your d4data folder, the same way d4data’s parse.js does.
        </Body1>
        <Field label="Game install">
          {installs.isLoading && <Spinner size="tiny" label="Looking for installs…" />}
          <RadioGroup value={install} onChange={(_, d) => setInstall(d.value)}>
            {installOptions.map((i) => (
              <Radio
                key={i.path}
                value={i.path}
                label={
                  <span>
                    {i.version ? `${i.version} · ` : ''}
                    <span className={styles.path}>{i.path}</span>
                  </span>
                }
              />
            ))}
          </RadioGroup>
          <div className={styles.row}>
            <Button
              size="small"
              onClick={() =>
                void browse((p) => {
                  setExtraInstalls((l) => (l.includes(p) ? l : [...l, p]));
                  setInstall(p);
                })
              }
            >
              Other folder…
            </Button>
          </div>
        </Field>
        <Field label="d4data folder (definitions.json and attributeList.json for this patch)">
          {candidates.isSuccess && defsOptions.length === 0 && (
            <Caption1 className={styles.muted}>
              None found yet. Pick the folder you cloned d4data into (the one with definitions.json).
            </Caption1>
          )}
          <RadioGroup value={defs} onChange={(_, d) => setDefs(d.value)}>
            {defsOptions.map((d) => (
              <Radio key={d} value={d} label={<span className={styles.path}>{d}</span>} />
            ))}
          </RadioGroup>
          <div className={styles.row}>
            <Button
              size="small"
              onClick={() =>
                void browse((p) => {
                  setExtraDefs((l) => (l.includes(p) ? l : [...l, p]));
                  setDefs(p);
                })
              }
            >
              Other folder…
            </Button>
          </div>
        </Field>
        {check.isFetching && <Spinner size="tiny" label="Checking…" />}
        {c?.installError && (
          <MessageBar intent="error">
            <MessageBarBody>{c.installError}</MessageBarBody>
          </MessageBar>
        )}
        {c?.defsError && (
          <MessageBar intent="error">
            <MessageBarBody>{c.defsError}</MessageBarBody>
          </MessageBar>
        )}
        {mismatch && (
          <MessageBar intent="warning">
            <MessageBarBody>{mismatch}</MessageBarBody>
          </MessageBar>
        )}
        {c?.gameRunning ? (
          <MessageBar intent="error">
            <MessageBarBody>Diablo IV is running. Close the game, then check again.</MessageBarBody>
            <Button size="small" onClick={() => void check.refetch()}>
              Check again
            </Button>
          </MessageBar>
        ) : (
          keepClosed
        )}
      </>
    );
    actions = (
      <>
        <Button onClick={close}>Cancel</Button>
        <Button
          appearance="primary"
          className={styles.nowrap}
          disabled={busy || !ready}
          onClick={() => void chooseOutput()}
        >
          Choose an output folder…
        </Button>
      </>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(_, d) => (d.open ? onOpenChange(true) : close())}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent className={styles.content}>
            {body}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>{actions}</DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
