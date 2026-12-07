// Notebooks: write up findings as an ordered list of blocks (notes, file cards, snippets, diffs, logic, pictures)
// added from the other views, then copy them as Markdown, save a .md file with its pictures, or split them into
// posts of a chosen length. Edits are saved to the app data folder shortly after each change.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Input,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Spinner,
  Subtitle2,
  Tab,
  TabList,
  Textarea,
  tokens,
  Toast,
  ToastBody,
  ToastTitle,
  Tooltip,
  useToastController,
} from '@fluentui/react-components';
import {
  AddRegular,
  ArrowDownRegular,
  ArrowUpRegular,
  CodeRegular,
  CopyRegular,
  DeleteRegular,
  NotebookRegular,
  NoteAddRegular,
  OpenRegular,
  SaveRegular,
} from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useShareCredit } from '../community/credit';
import { PageHeader } from './PageHeader';
import { APP_TOASTER } from '../shell/toast';
import { useUndoToast } from '../shell/undo';
import {
  notebookDelete,
  notebookExport,
  notebookImage,
  notebookLoad,
  notebookSave,
  notebooksAvailable,
} from '../notebooks/api';
import {
  BLOCK_LABEL,
  blockMarkdown,
  emptyNotebook,
  newId,
  notebookMarkdown,
  notebookParts,
  splitPosts,
  type Block,
  type Notebook,
} from '../notebooks/model';
import { NOTEBOOKS_KEY, notebookKey, rememberNotebook, useNotebookList } from '../notebooks/store';
import { nameOf } from '../names';

export interface NotebooksSearch {
  id?: string;
}

export function validateNotebooksSearch(search: Record<string, unknown>): NotebooksSearch {
  return typeof search.id === 'string' && /^[a-z0-9-]{1,64}$/.test(search.id) ? { id: search.id } : {};
}

const SAVE_DELAY_MS = 600;
const POST_KEY = 'hc.postLength';
const DEFAULT_POST = 2000;

type View = 'edit' | 'markdown' | 'posts';

const useStyles = makeStyles({
  layout: { display: 'flex', gap: '16px', alignItems: 'flex-start', minHeight: 0 },
  list: {
    width: '240px',
    flexShrink: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  listItem: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    textAlign: 'left',
    gap: '2px',
    padding: '8px 10px',
    borderRadius: tokens.borderRadiusMedium,
    border: 'none',
    backgroundColor: 'transparent',
    color: tokens.colorNeutralForeground1,
    cursor: 'pointer',
    ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  listItemOn: { backgroundColor: tokens.colorSubtleBackgroundSelected },
  muted: { color: tokens.colorNeutralForeground3 },
  editor: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '12px' },
  titleRow: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  titleInput: { flex: 1, minWidth: '220px', fontSize: tokens.fontSizeBase400 },
  toolbar: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' },
  blocks: { display: 'flex', flexDirection: 'column', gap: '10px' },
  block: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '10px 12px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    border: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  blockHead: { display: 'flex', gap: '8px', alignItems: 'center' },
  blockSource: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  grow: { flex: 1, minWidth: '160px' },
  lang: { width: '110px' },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  pre: {
    margin: 0,
    padding: '8px 10px',
    maxHeight: '420px',
    overflow: 'auto',
    whiteSpace: 'pre',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundPressed,
  },
  wrap: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  add: { color: tokens.colorPaletteGreenForeground1 },
  del: { color: tokens.colorPaletteRedForeground1 },
  image: {
    maxWidth: '100%',
    maxHeight: '480px',
    alignSelf: 'flex-start',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  empty: { display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-start', paddingTop: '12px' },
  posts: { display: 'flex', flexDirection: 'column', gap: '12px' },
  postHead: { display: 'flex', gap: '8px', alignItems: 'center' },
  lengthInput: { width: '110px' },
});

function readPostLength(): number {
  try {
    const n = Number(localStorage.getItem(POST_KEY));
    return Number.isFinite(n) && n >= 200 ? n : DEFAULT_POST;
  } catch {
    return DEFAULT_POST;
  }
}

function sourceText(block: Block): string {
  switch (block.type) {
    case 'file':
      return `${block.group ?? '?'}/${block.name ?? '?'} · SNO ${block.sno} · ${block.buildLabel}`;
    case 'diff':
    case 'logic':
      return block.title;
    case 'image':
      return `${block.width} × ${block.height}`;
    default:
      return block.source?.buildLabel ?? '';
  }
}

export function NotebooksPage() {
  const styles = useStyles();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { dispatchToast } = useToastController(APP_TOASTER);
  const { id } = useSearch({ strict: false }) as NotebooksSearch;
  const { data: list = [], isLoading: listLoading } = useNotebookList();
  const app = notebooksAvailable();

  const nbQuery = useQuery({
    queryKey: notebookKey(id ?? ''),
    queryFn: () => notebookLoad(id ?? ''),
    enabled: !!id,
  });

  const [draft, setDraft] = useState<Notebook | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [view, setView] = useState<View>('edit');
  const [postLength, setPostLength] = useState(readPostLength);
  const credit = useShareCredit();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const pending = useRef<Notebook | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const inFlight = useRef<Promise<void> | null>(null);

  const toast = useCallback(
    (title: string, body?: string, intent: 'success' | 'error' | 'warning' | 'info' = 'success') =>
      dispatchToast(
        <Toast>
          <ToastTitle>{title}</ToastTitle>
          {body && <ToastBody>{body}</ToastBody>}
        </Toast>,
        { intent, timeout: intent === 'error' ? 8000 : 4000 },
      ),
    [dispatchToast],
  );

  /** Writes the latest unsaved edit now; one save at a time, the newest edit written last. */
  const flush = useCallback(async (): Promise<void> => {
    window.clearTimeout(timer.current);
    if (inFlight.current) {
      await inFlight.current;
      if (pending.current) return flush();
      return;
    }
    const nb = pending.current;
    if (!nb) return;
    pending.current = null;
    setSaveState('saving');
    const run = (async () => {
      try {
        await notebookSave(nb);
        client.setQueryData(notebookKey(nb.id), nb);
        void client.invalidateQueries({ queryKey: NOTEBOOKS_KEY });
        setSaveState(pending.current ? 'saving' : 'saved');
        setSaveError(null);
      } catch (e) {
        setSaveState('error');
        setSaveError(e instanceof Error ? e.message : String(e));
      }
    })();
    inFlight.current = run;
    try {
      await run;
    } finally {
      inFlight.current = null;
    }
  }, [client]);

  // Save what's pending when leaving a notebook or the page.
  useEffect(() => () => void flush(), [id, flush]);

  useEffect(() => {
    if (!id) setDraft(null);
    else if (nbQuery.data && nbQuery.data.id === id) {
      setDraft((cur) => (cur?.id === id ? cur : nbQuery.data));
      rememberNotebook(id);
    }
  }, [id, nbQuery.data]);

  const change = useCallback(
    (fn: (nb: Notebook) => Notebook) => {
      setDraft((prev) => {
        if (!prev) return prev;
        const next = { ...fn(prev), updated: Date.now() };
        pending.current = next;
        return next;
      });
      setSaveState('saving');
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
    },
    [flush],
  );

  const updateBlock = useCallback(
    (blockId: string, patch: Partial<Block>) =>
      change((nb) => ({
        ...nb,
        blocks: nb.blocks.map((b) => (b.id === blockId ? ({ ...b, ...patch } as Block) : b)),
      })),
    [change],
  );

  const moveBlock = (index: number, by: -1 | 1) =>
    change((nb) => {
      const to = index + by;
      if (to < 0 || to >= nb.blocks.length) return nb;
      const blocks = [...nb.blocks];
      [blocks[index], blocks[to]] = [blocks[to], blocks[index]];
      return { ...nb, blocks };
    });

  const undoable = useUndoToast();
  const removeBlock = (blockId: string) => {
    const at = draft?.blocks.findIndex((b) => b.id === blockId) ?? -1;
    const block = at >= 0 ? draft!.blocks[at] : undefined;
    change((nb) => ({ ...nb, blocks: nb.blocks.filter((b) => b.id !== blockId) }));
    if (block)
      undoable('Removed a block', () =>
        change((nb) => {
          if (nb.blocks.some((b) => b.id === block.id)) return nb;
          const blocks = [...nb.blocks];
          blocks.splice(Math.min(at, blocks.length), 0, block);
          return { ...nb, blocks };
        }),
      );
  };

  const addBlock = (block: Block) => change((nb) => ({ ...nb, blocks: [...nb.blocks, block] }));

  const createNotebook = async () => {
    try {
      const nb = emptyNotebook('Untitled notebook');
      nb.blocks.push({ id: newId('b'), type: 'text', text: '' });
      await notebookSave(nb);
      client.setQueryData(notebookKey(nb.id), nb);
      await client.invalidateQueries({ queryKey: NOTEBOOKS_KEY });
      setView('edit');
      void navigate({ to: '/notebooks', search: { id: nb.id } });
    } catch (e) {
      toast('Couldn’t make a notebook', String(e), 'error');
    }
  };

  const deleteNotebook = async () => {
    if (!draft) return;
    // drop the unsaved edit so it can't write the notebook back
    window.clearTimeout(timer.current);
    pending.current = null;
    const title = draft.title;
    try {
      await notebookDelete(draft.id);
      client.removeQueries({ queryKey: notebookKey(draft.id) });
      await client.invalidateQueries({ queryKey: NOTEBOOKS_KEY });
      setConfirmDelete(false);
      setDraft(null);
      void navigate({ to: '/notebooks', search: {} });
      toast(`Deleted “${title}”`);
    } catch (e) {
      toast('Couldn’t delete the notebook', String(e), 'error');
    }
  };

  const copyText = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${what}`);
    } catch (e) {
      toast('Couldn’t copy', String(e), 'error');
    }
  };

  const copyImage = async (block: Extract<Block, { type: 'image' }>) => {
    if (!draft) return;
    try {
      const png = await notebookImage(draft.id, block.image);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
      toast('Copied the picture');
    } catch (e) {
      toast('Couldn’t copy the picture', String(e), 'error');
    }
  };

  const saveMarkdown = async () => {
    if (!draft) return;
    await flush();
    try {
      const done = await notebookExport(draft.id, notebookMarkdown(draft, 'folder', credit), `${draft.title.trim() || 'notebook'}.md`);
      if (done) {
        toast(
          'Saved the notebook',
          done.images > 0 ? `${done.path}, with ${done.images} picture${done.images === 1 ? '' : 's'} in ${done.imagesDir}` : done.path,
        );
        if (done.missing.length > 0)
          toast(
            `${done.missing.length} picture${done.missing.length === 1 ? ' is' : 's are'} missing`,
            `Not found in the notebook's folder: ${done.missing.join(', ')}`,
            'warning',
          );
      }
    } catch (e) {
      toast('Couldn’t save the notebook', String(e), 'error');
    }
  };

  const markdown = useMemo(() => (draft ? notebookMarkdown(draft, 'note', credit) : ''), [draft, credit]);
  const posts = useMemo(
    () => (draft && view === 'posts' ? splitPosts(notebookParts(draft, 'note', credit), postLength) : []),
    [draft, view, postLength, credit],
  );

  const setLength = (value: string) => {
    const n = Math.floor(Number(value));
    if (!Number.isFinite(n)) return;
    setPostLength(n);
    if (n >= 200)
      try {
        localStorage.setItem(POST_KEY, String(n));
      } catch {
        // remembered for this session only
      }
  };

  return (
    <>
      <PageHeader
        title="Notebooks"
        help="page.notebooks"
        description="Write up findings with notes, file cards, snippets, diffs, logic and pictures added from the other views, then copy them as Markdown, save a .md file or split them into posts."
      />
      {!app && (
        <MessageBar intent="info">
          <MessageBarBody>Notebooks are kept by the desktop app, so they only work in the Horadric Codex window.</MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.layout}>
        <nav className={styles.list} aria-label="Notebooks">
          <Button icon={<AddRegular />} onClick={() => void createNotebook()} disabled={!app} data-help="notebooks-new">
            New notebook
          </Button>
          {listLoading && <Spinner size="tiny" />}
          {list.map((n) => (
            <button
              key={n.id}
              type="button"
              className={mergeClasses(styles.listItem, n.id === id && styles.listItemOn)}
              aria-current={n.id === id ? 'page' : undefined}
              onClick={() => void navigate({ to: '/notebooks', search: { id: n.id } })}
            >
              <Body1>{n.title || 'Untitled'}</Body1>
              <Caption1 className={styles.muted}>
                {n.blocks} block{n.blocks === 1 ? '' : 's'} · {n.updated ? new Date(n.updated).toLocaleString() : '—'}
              </Caption1>
            </button>
          ))}
          {!listLoading && list.length === 0 && app && (
            <Caption1 className={styles.muted}>No notebooks yet. Make one here, or use “Add to notebook” on a file, a graph, a diff or a texture.</Caption1>
          )}
        </nav>

        <div className={styles.editor}>
          {!id && (
            <div className={styles.empty}>
              <NotebookRegular fontSize={40} className={styles.muted} />
              <Body1>Pick a notebook, or make a new one.</Body1>
            </div>
          )}
          {id && nbQuery.isLoading && <Spinner size="small" label="Opening…" />}
          {id && !nbQuery.isLoading && !nbQuery.data && !draft && (
            <MessageBar intent="warning">
              <MessageBarBody>That notebook isn’t there any more.</MessageBarBody>
            </MessageBar>
          )}
          {draft && draft.id === id && (
            <>
              <div className={styles.titleRow}>
                <Input
                  className={styles.titleInput}
                  aria-label="Notebook title"
                  appearance="underline"
                  value={draft.title}
                  onChange={(_, d) => change((nb) => ({ ...nb, title: d.value }))}
                />
                <Caption1 className={styles.muted} role="status">
                  {saveState === 'saving' ? 'Saving…' : saveState === 'error' ? 'Not saved' : 'Saved'}
                </Caption1>
                <Tooltip content="Delete this notebook" relationship="label">
                  <Button appearance="subtle" icon={<DeleteRegular />} onClick={() => setConfirmDelete(true)} />
                </Tooltip>
              </div>
              {saveError && (
                <MessageBar intent="error">
                  <MessageBarBody>Couldn’t save: {saveError}</MessageBarBody>
                </MessageBar>
              )}
              <div className={styles.toolbar}>
                <TabList size="small" selectedValue={view} onTabSelect={(_, d) => setView(d.value as View)}>
                  <Tab value="edit">Edit</Tab>
                  <Tab value="markdown">Markdown</Tab>
                  <Tab value="posts">Posts</Tab>
                </TabList>
                <div className={styles.grow} />
                <Button icon={<CopyRegular />} onClick={() => void copyText(markdown, 'the notebook as Markdown')}>
                  Copy as Markdown
                </Button>
                <Button icon={<SaveRegular />} onClick={() => void saveMarkdown()}>
                  Save as .md…
                </Button>
              </div>

              {view === 'edit' && (
                <>
                  <div className={styles.blocks}>
                    {draft.blocks.map((block, i) => (
                      <section key={block.id} className={styles.block} aria-label={`${BLOCK_LABEL[block.type]} ${i + 1}`}>
                        <div className={styles.blockHead}>
                          <Badge appearance="tint" color="informative">
                            {BLOCK_LABEL[block.type]}
                          </Badge>
                          <Caption1 className={mergeClasses(styles.muted, styles.blockSource)}>{sourceText(block)}</Caption1>
                          {block.type === 'file' && (
                            <Tooltip content="Open the file" relationship="label">
                              <Button
                                size="small"
                                appearance="subtle"
                                icon={<OpenRegular />}
                                onClick={() =>
                                  void navigate({
                                    to: '/entity/$build/$sno',
                                    params: { build: block.build, sno: String(block.sno) },
                                  })
                                }
                              />
                            </Tooltip>
                          )}
                          <Tooltip content="Move up" relationship="label">
                            <Button size="small" appearance="subtle" icon={<ArrowUpRegular />} disabled={i === 0} onClick={() => moveBlock(i, -1)} />
                          </Tooltip>
                          <Tooltip content="Move down" relationship="label">
                            <Button
                              size="small"
                              appearance="subtle"
                              icon={<ArrowDownRegular />}
                              disabled={i === draft.blocks.length - 1}
                              onClick={() => moveBlock(i, 1)}
                            />
                          </Tooltip>
                          <Tooltip content={block.type === 'image' ? 'Copy the picture' : 'Copy as Markdown'} relationship="label">
                            <Button
                              size="small"
                              appearance="subtle"
                              icon={<CopyRegular />}
                              onClick={() =>
                                void (block.type === 'image'
                                  ? copyImage(block)
                                  : copyText(blockMarkdown(block), `the ${BLOCK_LABEL[block.type].toLowerCase()}`))
                              }
                            />
                          </Tooltip>
                          <Tooltip content="Remove" relationship="label">
                            <Button size="small" appearance="subtle" icon={<DeleteRegular />} onClick={() => removeBlock(block.id)} />
                          </Tooltip>
                        </div>
                        <BlockEditor notebookId={draft.id} block={block} onChange={(patch) => updateBlock(block.id, patch)} />
                      </section>
                    ))}
                  </div>
                  <div className={styles.toolbar}>
                    <Button icon={<NoteAddRegular />} onClick={() => addBlock({ id: newId('b'), type: 'text', text: '' })}>
                      Add a note
                    </Button>
                    <Button
                      icon={<CodeRegular />}
                      onClick={() => addBlock({ id: newId('b'), type: 'code', language: 'json', code: '', caption: '' })}
                    >
                      Add a snippet
                    </Button>
                  </div>
                </>
              )}

              {view === 'markdown' && (
                <>
                  <Caption1 className={styles.muted}>
                    Plain CommonMark: it reads the same in chat apps, on GitHub and on forums. Pictures can’t go on the
                    clipboard with the text; “Save as .md…” writes them to a folder next to the file.
                  </Caption1>
                  <pre className={mergeClasses(styles.pre, styles.wrap)} aria-label="Markdown">
                    {markdown}
                  </pre>
                </>
              )}

              {view === 'posts' && (
                <>
                  <div className={styles.row}>
                    <Caption1>Characters per post</Caption1>
                    <Input
                      className={styles.lengthInput}
                      aria-label="Characters per post"
                      type="number"
                      min={200}
                      step={100}
                      value={String(postLength)}
                      onChange={(_, d) => setLength(d.value)}
                    />
                    <Caption1 className={styles.muted}>
                      {posts.length} post{posts.length === 1 ? '' : 's'}. Blocks stay whole where they fit; a long one is cut at line
                      ends with its code fence closed and reopened.
                    </Caption1>
                  </div>
                  <div className={styles.posts}>
                    {posts.map((post, i) => (
                      <section key={i} aria-label={`Post ${i + 1}`}>
                        <div className={styles.postHead}>
                          <Subtitle2>
                            Post {i + 1} of {posts.length}
                          </Subtitle2>
                          <Caption1 className={styles.muted}>{post.length} characters</Caption1>
                          <Button size="small" icon={<CopyRegular />} onClick={() => void copyText(post, `post ${i + 1}`)}>
                            Copy
                          </Button>
                        </div>
                        <pre className={mergeClasses(styles.pre, styles.wrap)}>{post}</pre>
                      </section>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>

      <Dialog open={confirmDelete} onOpenChange={(_, d) => setConfirmDelete(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Delete “{draft?.title || 'Untitled'}”?</DialogTitle>
            <DialogContent>
              Its blocks and pictures are removed from the app data folder. Markdown files you saved elsewhere stay. This
              can’t be undone.
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setConfirmDelete(false)}>Keep it</Button>
              <Button appearance="primary" onClick={() => void deleteNotebook()}>
                Delete
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}

function rowsFor(text: string, min: number, max: number): number {
  return Math.min(max, Math.max(min, text.split('\n').length + 1));
}

function BlockEditor({
  notebookId,
  block,
  onChange,
}: {
  notebookId: string;
  block: Block;
  onChange: (patch: Partial<Block>) => void;
}) {
  const styles = useStyles();
  switch (block.type) {
    case 'text':
      return (
        <Textarea
          aria-label="Note"
          placeholder="Write in Markdown: **bold**, *italic*, `code`, - lists, [links](https://…)"
          resize="vertical"
          rows={rowsFor(block.text, 3, 16)}
          value={block.text}
          onChange={(_, d) => onChange({ text: d.value })}
        />
      );
    case 'file':
      return (
        <>
          <Body1>
            <strong>{nameOf(block.display, block.name, block.sno)}</strong>
          </Body1>
          <Textarea
            aria-label="Note on this file"
            placeholder="What matters about this file"
            resize="vertical"
            rows={rowsFor(block.note, 2, 10)}
            value={block.note}
            onChange={(_, d) => onChange({ note: d.value })}
          />
        </>
      );
    case 'code':
      return (
        <>
          <div className={styles.row}>
            <Input
              className={styles.grow}
              aria-label="Caption"
              placeholder="Caption (optional)"
              value={block.caption}
              onChange={(_, d) => onChange({ caption: d.value })}
            />
            <Input
              className={styles.lang}
              aria-label="Language"
              placeholder="language"
              value={block.language}
              onChange={(_, d) => onChange({ language: d.value })}
            />
          </div>
          <Textarea
            aria-label="Code"
            textarea={{ className: styles.mono, spellCheck: false }}
            resize="vertical"
            rows={rowsFor(block.code, 4, 20)}
            value={block.code}
            onChange={(_, d) => onChange({ code: d.value })}
          />
        </>
      );
    case 'diff':
      return (
        <>
          <Input aria-label="Title" value={block.title} onChange={(_, d) => onChange({ title: d.value })} />
          <pre className={styles.pre}>
            {block.rows.map((r, i) => (
              <span key={i}>
                {r.kind !== 'add' && <span className={styles.del}>{`- ${r.path || '(root)'}: ${r.old}\n`}</span>}
                {r.kind !== 'del' && <span className={styles.add}>{`+ ${r.path || '(root)'}: ${r.new}\n`}</span>}
              </span>
            ))}
            {block.more > 0 && `… and ${block.more} more`}
          </pre>
        </>
      );
    case 'logic':
      return (
        <>
          <Input aria-label="Title" value={block.title} onChange={(_, d) => onChange({ title: d.value })} />
          <Textarea
            aria-label="Logic"
            textarea={{ className: styles.mono, spellCheck: false }}
            resize="vertical"
            rows={rowsFor(block.text, 4, 24)}
            value={block.text}
            onChange={(_, d) => onChange({ text: d.value })}
          />
        </>
      );
    case 'image':
      return (
        <>
          <NotebookPicture notebookId={notebookId} name={block.image} alt={block.caption} />
          <Input
            aria-label="Caption"
            placeholder="Caption"
            value={block.caption}
            onChange={(_, d) => onChange({ caption: d.value })}
          />
        </>
      );
  }
}

function NotebookPicture({ notebookId, name, alt }: { notebookId: string; name: string; alt: string }) {
  const styles = useStyles();
  const { data, error } = useQuery({
    queryKey: ['notebookImage', notebookId, name],
    queryFn: () => notebookImage(notebookId, name),
    staleTime: Infinity,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!data) return;
    const u = URL.createObjectURL(new Blob([data], { type: 'image/png' }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [data]);
  if (error) return <Caption1>The picture is missing ({String(error)}).</Caption1>;
  if (!url) return <Spinner size="tiny" />;
  return <img className={styles.image} src={url} alt={alt} />;
}
