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
  Input,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Spinner,
  tokens,
} from '@fluentui/react-components';
import { FolderOpenRegular } from '@fluentui/react-icons';
import {
  indexTarget,
  inspectFolder,
  LABEL_MAX,
  pickFolder,
  startIndex,
  type FolderInfo,
  type TargetCheck,
} from '../../api';
import { useBuilds } from '../../builds';

const useStyles = makeStyles({
  content: { display: 'flex', flexDirection: 'column', gap: '14px' },
  facts: {
    display: 'grid',
    gridTemplateColumns: 'max-content 1fr',
    columnGap: '16px',
    rowGap: '2px',
    color: tokens.colorNeutralForeground2,
  },
  path: { fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-all' },
  row: { display: 'flex', gap: '8px', alignItems: 'center' },
});

export function AddBuildDialog({
  open,
  onOpenChange,
  initialFolder = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A folder to look at straight away (e.g. a d4data clone the app just made). */
  initialFolder?: string | null;
}) {
  const styles = useStyles();
  const { refresh } = useBuilds();
  const [folder, setFolder] = useState<string | null>(null);
  const [info, setInfo] = useState<FolderInfo | null>(null);
  const [label, setLabel] = useState('');
  const [floats, setFloats] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<TargetCheck | null>(null);
  const [repoint, setRepoint] = useState(false);

  const reset = () => {
    setFolder(null);
    setInfo(null);
    setLabel('');
    setError(null);
    setBusy(false);
    setCheck(null);
    setRepoint(false);
  };

  // What Start would do with this name: update, a new build, or refused because another build has the name.
  useEffect(() => {
    if (!folder || !info) return;
    let stale = false;
    const t = window.setTimeout(() => {
      indexTarget(folder, label, repoint)
        .then((c) => !stale && setCheck(c))
        .catch((e) => !stale && setCheck({ target: null, taken: null, error: String(e) }));
    }, 150);
    return () => {
      stale = true;
      window.clearTimeout(t);
    };
  }, [folder, info, label, repoint]);

  const inspect = async (picked: string) => {
    setError(null);
    try {
      setBusy(true);
      setFolder(picked);
      const result = await inspectFolder(picked);
      setInfo(result);
      setLabel(result.suggestedLabel);
    } catch (e) {
      setInfo(null);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    setError(null);
    try {
      const picked = await pickFolder();
      if (picked) await inspect(picked);
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    if (open && initialFolder) void inspect(initialFolder);
    // only when the dialog opens with a folder
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialFolder]);

  const start = async () => {
    if (!folder) return;
    setBusy(true);
    setError(null);
    try {
      await startIndex(folder, label, floats, repoint);
      refresh();
      reset();
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(_, d) => {
        if (!d.open) reset();
        onOpenChange(d.open);
      }}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Add a build</DialogTitle>
          <DialogContent className={styles.content}>
            <Body1>
              Pick a Diablo IV data JSON export: the <b>json</b> folder (with base, enUS_Text and enUS_Speech in it) or
              the folder above it. It is only read, never changed.
            </Body1>
            <div className={styles.row}>
              <Button icon={<FolderOpenRegular />} onClick={() => void choose()} disabled={busy}>
                {folder ? 'Choose another folder…' : 'Choose folder…'}
              </Button>
              {busy && !info && <Spinner size="tiny" />}
            </div>

            {info && (
              <div className={styles.facts}>
                <Caption1>Folder</Caption1>
                <Caption1 className={styles.path}>{info.layout.root}</Caption1>
                <Caption1>Version</Caption1>
                <Caption1>{info.layout.version ?? 'not found (no buildVersion.txt)'}</Caption1>
                <Caption1>Contents</Caption1>
                <Caption1>
                  {info.layout.sections.join(', ')} · {info.layout.groupFolders} group folders
                </Caption1>
                <Caption1>Helper files</Caption1>
                <Caption1>{info.layout.helpers.length > 0 ? info.layout.helpers.join(', ') : 'none found'}</Caption1>
              </div>
            )}

            {info?.existing && (
              <MessageBar intent="info">
                <MessageBarBody>
                  This folder is already indexed as “{info.existing.label}”. Indexing it again only re-reads files that
                  changed.
                </MessageBarBody>
              </MessageBar>
            )}

            {info && (
              <>
                <Field
                  label="Name"
                  hint="Shown in the build switcher, e.g. “3.3.0 live” or “3.3.0 PTR”."
                  required
                  validationState={check?.error && !check.target ? 'error' : 'none'}
                  validationMessage={check?.target ? undefined : (check?.error ?? undefined)}
                >
                  <Input
                    value={label}
                    maxLength={LABEL_MAX}
                    onChange={(_, d) => {
                      setLabel(d.value);
                      setRepoint(false);
                    }}
                  />
                </Field>
                {check?.taken && (
                  <div className={styles.row}>
                    <Button size="small" onClick={() => setLabel(check.taken!.suggestion)}>
                      Use “{check.taken.suggestion}”
                    </Button>
                  </div>
                )}
                {(check?.taken?.folderMissing || check?.target?.kind === 'repoint') && (
                  <Checkbox
                    checked={repoint}
                    onChange={(_, d) => setRepoint(Boolean(d.checked))}
                    label={`“${check?.taken?.label ?? label}” has no folder any more (moved or deleted). Point it at this folder instead; its index is rebuilt from here.`}
                  />
                )}
                {check?.target?.kind === 'update' && !info.existing && (
                  <Caption1>This folder is already indexed as “{check.target.label}”; it is updated.</Caption1>
                )}
                {check?.target?.kind === 'update' && check.target.label.toLowerCase() !== label.trim().toLowerCase() && (
                  <Caption1>The build “{check.target.label}” is renamed to “{label.trim()}”.</Caption1>
                )}
                <Checkbox
                  checked={floats}
                  onChange={(_, d) => setFloats(Boolean(d.checked))}
                  label="Index decimal numbers so they can be searched (makes the index larger)"
                />
              </>
            )}

            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              appearance="primary"
              disabled={!info || !label.trim() || busy || !check?.target}
              onClick={() => void start()}
            >
              Start indexing
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
