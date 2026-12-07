import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  tokens,
} from '@fluentui/react-components';

const SHORTCUTS: [keys: string, action: string][] = [
  ['Ctrl+K', 'Focus the search box'],
  ['Ctrl+1 … Ctrl+9', 'Go to Home, Search, Graph, Compare, Detective, Map, Textures, Notebooks, Settings'],
  ['Alt+← / Alt+→', 'Back / forward (the mouse side buttons too)'],
  ['?', 'Show this list'],
  ['F1', 'Open or close the help panel'],
  ['J / K, ↑ / ↓', 'Move through search results and the field tree'],
  ['Enter', 'Open the selected result or reference; expand or collapse a field'],
  ['← / →', 'Collapse / expand the selected field'],
  ['A, F, O, I, S, C, L, H, M, R, G', 'On a file: Summary, Fields, References, Referenced by, Strings, Logic, Placements, History, Model, Raw, Graph'],
  ['P', 'Pin or unpin the open file'],
  ['Double-click', 'In a graph: expand or collapse a node'],
];

const useStyles = makeStyles({
  table: {
    borderCollapse: 'collapse',
    width: '100%',
  },
  keys: {
    whiteSpace: 'nowrap',
    paddingRight: '24px',
    paddingTop: '6px',
    paddingBottom: '6px',
    fontFamily: tokens.fontFamilyMonospace,
    verticalAlign: 'top',
  },
  action: {
    paddingTop: '6px',
    paddingBottom: '6px',
  },
});

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const styles = useStyles();
  return (
    <Dialog open={open} onOpenChange={(_, data) => onOpenChange(data.open)}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogContent>
            <table className={styles.table}>
              <tbody>
                {SHORTCUTS.map(([keys, action]) => (
                  <tr key={keys}>
                    <td className={styles.keys}>{keys}</td>
                    <td className={styles.action}>{action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
