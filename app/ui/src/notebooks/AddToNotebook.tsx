// "Add to notebook" on views: a menu of notebooks (the last one used first) plus "New notebook". The blocks are
// made only when a notebook is picked, so taking a picture of a graph or texture costs nothing until then.
import { useState } from 'react';
import {
  Link,
  Menu,
  MenuButton,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Toast,
  ToastBody,
  ToastTitle,
  Tooltip,
  useToastController,
} from '@fluentui/react-components';
import { AddRegular, NotebookAddRegular, NotebookRegular } from '@fluentui/react-icons';
import { useNavigate } from '@tanstack/react-router';
import { APP_TOASTER } from '../shell/toast';
import { notebooksAvailable } from './api';
import type { NewBlock, NotebookInfo } from './model';
import { lastNotebook, useAddToNotebook, useNotebookList } from './store';

const MENU_SIZE = 8;

/** Notebooks for the menu: the last one used first, then the most recently changed. */
export function menuOrder(list: NotebookInfo[], last: string | null, size = MENU_SIZE): NotebookInfo[] {
  const first = list.find((n) => n.id === last);
  return (first ? [first, ...list.filter((n) => n !== first)] : list).slice(0, size);
}

export interface AddToNotebookProps {
  /** Makes the blocks to add; called when a notebook is picked. */
  make: () => NewBlock[] | Promise<NewBlock[]>;
  /** Title for a new notebook made from this menu. */
  newTitle?: string;
  label?: string;
  /** Icon-only button with a tooltip. */
  compact?: boolean;
  size?: 'small' | 'medium';
  appearance?: 'subtle' | 'secondary' | 'transparent';
  disabled?: boolean;
  /** The button's `data-tour` value, for the guided tours. */
  tour?: string;
}

export function AddToNotebook({
  make,
  newTitle,
  label = 'Add to notebook',
  compact = false,
  size = 'medium',
  appearance = 'subtle',
  disabled = false,
  tour,
}: AddToNotebookProps) {
  const { data: list = [] } = useNotebookList();
  const add = useAddToNotebook();
  const navigate = useNavigate();
  const { dispatchToast } = useToastController(APP_TOASTER);
  const [busy, setBusy] = useState(false);
  const app = notebooksAvailable();

  const run = async (id: string | null) => {
    setBusy(true);
    try {
      const blocks = await make();
      if (blocks.length === 0) return;
      const nb = await add(id, blocks, newTitle);
      dispatchToast(
        <Toast>
          <ToastTitle
            action={
              <Link onClick={() => void navigate({ to: '/notebooks', search: { id: nb.id } })}>Open</Link>
            }
          >
            Added to “{nb.title}”
          </ToastTitle>
        </Toast>,
        { intent: 'success', timeout: 4000 },
      );
    } catch (e) {
      dispatchToast(
        <Toast>
          <ToastTitle>Couldn’t add to the notebook</ToastTitle>
          <ToastBody>{e instanceof Error ? e.message : String(e)}</ToastBody>
        </Toast>,
        { intent: 'error', timeout: 8000 },
      );
    } finally {
      setBusy(false);
    }
  };

  const button = (
    <MenuButton
      appearance={appearance}
      size={size}
      icon={<NotebookAddRegular />}
      disabled={disabled || busy || !app}
      aria-label={compact ? label : undefined}
      data-tour={tour}
    >
      {compact ? undefined : busy ? 'Adding…' : label}
    </MenuButton>
  );

  return (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        {compact ? (
          <Tooltip content={app ? label : 'Notebooks work in the desktop app only'} relationship="label">
            {button}
          </Tooltip>
        ) : (
          button
        )}
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {list.length > 0 && (
            <MenuGroup>
              <MenuGroupHeader>Add to</MenuGroupHeader>
              {menuOrder(list, lastNotebook()).map((n) => (
                <MenuItem key={n.id} icon={<NotebookRegular />} onClick={() => void run(n.id)}>
                  {n.title || 'Untitled'}
                </MenuItem>
              ))}
            </MenuGroup>
          )}
          {list.length > 0 && <MenuDivider />}
          <MenuItem icon={<AddRegular />} onClick={() => void run(null)}>
            New notebook
          </MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
