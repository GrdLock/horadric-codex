// "What's new": the release notes dialog. WhatsNewOnStart opens it once after an update (the last version seen is
// kept in localStorage); Settings → About opens it again with every entry up to the running version.
import { useEffect, useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  Subtitle2,
  tokens,
} from '@fluentui/react-components';
import { getAppInfo } from '../tauri';
import { splashGone } from '../splash';
import { compareVersions, notesSince, type ReleaseNote } from './notes';

export const SEEN_KEY = 'hc.whatsNewSeen';

const useStyles = makeStyles({
  version: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '16px' },
  head: { display: 'flex', alignItems: 'center', gap: '8px' },
  kind: {
    color: tokens.colorNeutralForeground2,
    fontWeight: tokens.fontWeightSemibold,
    marginTop: '4px',
  },
  list: { margin: 0, paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '2px' },
});

const KINDS: [key: 'new' | 'improved' | 'fixed', label: string][] = [
  ['new', 'New'],
  ['improved', 'Improved'],
  ['fixed', 'Fixed'],
];

export function WhatsNewDialog({
  open,
  notes,
  current,
  onClose,
}: {
  open: boolean;
  notes: ReleaseNote[];
  current?: string | null;
  onClose: () => void;
}) {
  const styles = useStyles();
  return (
    <Dialog open={open} onOpenChange={(_, data) => !data.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>What's new</DialogTitle>
          <DialogContent>
            {notes.length === 0 && <Body1>No release notes for this version.</Body1>}
            {notes.map((note) => (
              <div key={note.version} className={styles.version}>
                <div className={styles.head}>
                  <Subtitle2 as="h3">Version {note.version}</Subtitle2>
                  {current && compareVersions(note.version, current) === 0 && (
                    <Badge appearance="tint" size="small">
                      this version
                    </Badge>
                  )}
                </div>
                {KINDS.map(([key, label]) => {
                  const items = note[key];
                  if (!items?.length) return null;
                  return (
                    <div key={key}>
                      <Caption1 className={styles.kind}>{label}</Caption1>
                      <ul className={styles.list}>
                        {items.map((item) => (
                          <li key={item}>
                            <Body1>{item}</Body1>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            ))}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              Close
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** Opens the notes once per new version, after the splash has gone. Mounted once in the Shell. */
export function WhatsNewOnStart() {
  const [shown, setShown] = useState<{ notes: ReleaseNote[]; current: string } | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const info = await getAppInfo().catch(() => null);
      if (!info || cancelled) return;
      const current = info.appVersion;
      const seen = localStorage.getItem(SEEN_KEY);
      if (seen === current) return;
      const notes = notesSince(seen, current);
      if (notes.length === 0) {
        localStorage.setItem(SEEN_KEY, current);
        return;
      }
      await splashGone();
      if (cancelled) return;
      // marked as seen only once it is actually on screen
      localStorage.setItem(SEEN_KEY, current);
      setShown({ notes, current });
      setOpen(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!shown) return null;
  return <WhatsNewDialog open={open} notes={shown.notes} current={shown.current} onClose={() => setOpen(false)} />;
}
