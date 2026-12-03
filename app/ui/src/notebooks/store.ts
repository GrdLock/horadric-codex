// Adding to notebooks from anywhere in the app: images are stored first, then the blocks are appended and the
// notebook saved. The Notebooks page edits its own copy and saves it shortly after each change.
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { notebookImageAdd, notebookList, notebookLoad, notebookSave } from './api';
import { emptyNotebook, newId, type Block, type NewBlock, type Notebook } from './model';

const LAST_KEY = 'hc.lastNotebook';

export const NOTEBOOKS_KEY = ['notebooks'] as const;
export const notebookKey = (id: string) => ['notebook', id] as const;

export function lastNotebook(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

export function rememberNotebook(id: string) {
  try {
    localStorage.setItem(LAST_KEY, id);
  } catch {
    // private window or blocked storage: only the ordering of the menu is lost
  }
}

export function useNotebookList() {
  return useQuery({ queryKey: NOTEBOOKS_KEY, queryFn: notebookList });
}

/** The notebook with blocks appended (a new object; `updated` set to now). */
export function withBlocks(nb: Notebook, blocks: Block[], now = Date.now()): Notebook {
  return { ...nb, updated: now, blocks: [...nb.blocks, ...blocks] };
}

/** Gives each new block an id, storing image blocks' pictures in the notebook's folder. */
export async function materialise(notebookId: string, blocks: NewBlock[]): Promise<Block[]> {
  const out: Block[] = [];
  for (const block of blocks) {
    if ('png' in block) {
      const { png, ...rest } = block;
      const image = await notebookImageAdd(notebookId, png);
      out.push({ ...rest, id: newId('b'), image });
    } else {
      out.push({ ...block, id: newId('b') } as Block);
    }
  }
  return out;
}

/** Appends blocks to a notebook (or to a new one with `newTitle` when `id` is null) and returns it. */
export async function addToNotebook(
  client: QueryClient,
  id: string | null,
  blocks: NewBlock[],
  newTitle = 'Untitled notebook',
): Promise<Notebook> {
  let nb = id ? await notebookLoad(id) : emptyNotebook(newTitle);
  if (!nb) throw new Error('That notebook is gone. It may have been deleted.');
  nb = withBlocks(nb, await materialise(nb.id, blocks));
  await notebookSave(nb);
  rememberNotebook(nb.id);
  client.setQueryData(notebookKey(nb.id), nb);
  await client.invalidateQueries({ queryKey: NOTEBOOKS_KEY });
  return nb;
}

export function useAddToNotebook() {
  const client = useQueryClient();
  return (id: string | null, blocks: NewBlock[], newTitle?: string) => addToNotebook(client, id, blocks, newTitle);
}
