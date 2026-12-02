import {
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
  Spinner,
  tokens,
} from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { buildLog, type BuildRow } from '../../api';

const useStyles = makeStyles({
  list: {
    maxHeight: '420px',
    overflow: 'auto',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  error: { color: tokens.colorPaletteRedForeground1 },
});

export function LogDialog({
  build,
  open,
  onOpenChange,
}: {
  build: BuildRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const styles = useStyles();
  const { data, isLoading } = useQuery({
    queryKey: ['log', build.id, build.indexedAt],
    queryFn: () => buildLog(build.id),
    enabled: open,
    staleTime: 0,
  });
  return (
    <Dialog open={open} onOpenChange={(_, d) => onOpenChange(d.open)}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Log for {build.label}</DialogTitle>
          <DialogContent>
            {isLoading ? (
              <Spinner size="small" />
            ) : data && data.length > 0 ? (
              <div className={styles.list}>
                {data.map((entry, i) => (
                  <div key={i} className={entry.level === 'error' ? styles.error : undefined}>
                    <Caption1>{new Date(entry.at * 1000).toLocaleString()}</Caption1> {entry.message}
                  </div>
                ))}
              </div>
            ) : (
              <Body1>Nothing logged. Read errors, cancellations and checks show up here.</Body1>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
