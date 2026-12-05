// Detective → Tripwires: saved facts about a build's contents, checked on the newest build against the one before.
import { useState } from 'react';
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
  Spinner,
  Textarea,
  Tooltip,
} from '@fluentui/react-components';
import { AddRegular, ArrowClockwiseRegular, DeleteRegular, EditRegular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { tripwireRemove, tripwireSave, tripwiresCheck, type TripwireFound, type TripwireRow } from '../../api';
import { formatCount } from '../../format';
import { Term } from '../../help/Term';
import { ErrorNote, useToolStyles, StackTable } from './common';
import { TripwireDialog } from './TripwireDialog';

const SHOWN_VALUES = 8;

function FoundCell({ found, label }: { found: TripwireFound | null; label?: string }) {
  const styles = useToolStyles();
  if (!found) return <Caption1 className={styles.muted}>—</Caption1>;
  const more = found.values.length - SHOWN_VALUES;
  return (
    <div>
      {label && <Caption1 className={styles.muted}>{label}: </Caption1>}
      <span>{found.text}</span>
      {!found.holds && found.values.length > 0 && (
        <pre className={styles.mono} style={{ margin: '2px 0 0', whiteSpace: 'pre-wrap' }}>
          {found.values.slice(0, SHOWN_VALUES).join('\n')}
          {more > 0 ? `\n… ${formatCount(more)} more` : ''}
        </pre>
      )}
    </div>
  );
}

function NoteDialog({ row, onClose }: { row: TripwireRow; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState(row.tripwire.note);
  const save = async () => {
    await tripwireSave({ ...row.tripwire, note: note.trim() });
    await queryClient.invalidateQueries({ queryKey: ['tripwires'] });
    onClose();
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Why you set it</DialogTitle>
          <DialogContent>
            <Body1>{row.sentence}</Body1>
            <Textarea style={{ width: '100%', marginTop: '8px' }} value={note} onChange={(_, d) => setNote(d.value)} resize="vertical" />
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button appearance="primary" onClick={() => void save()}>
              Save
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function Tripwires({ build }: { build: string }) {
  const styles = useToolStyles();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TripwireRow | null>(null);
  const q = useQuery({ queryKey: ['tripwires'], queryFn: () => tripwiresCheck() });
  const r = q.data;
  const remove = async (id: string) => {
    await tripwireRemove(id);
    await queryClient.invalidateQueries({ queryKey: ['tripwires'] });
  };

  return (
    <>
      <div className={styles.tools}>
        <Body1 className={styles.about}>
          A <Term id="tripwire">tripwire</Term> is a fact you want to hear about the moment it stops being true: how many
          files reference a file, a field&apos;s value, a row&apos;s list, a quest&apos;s logic, a label count, or whether a
          file exists. They are checked on the newest build after every index, against the build before it. Set one here,
          or with the eye button on a file, a row or a field.
        </Body1>
        <div className={styles.form}>
          <Button appearance="primary" icon={<AddRegular />} onClick={() => setAdding(true)} data-help="tripwires-new">
            New tripwire
          </Button>
          <Button icon={<ArrowClockwiseRegular />} disabled={q.isFetching} onClick={() => void q.refetch()}>
            Check again
          </Button>
          {r && r.build && (
            <Caption1 className={styles.muted}>
              Checked on {r.build}
              {r.before ? `, compared with ${r.before}` : ''} · {formatCount(r.changed)} changed of {formatCount(r.rows.length)}
            </Caption1>
          )}
        </div>
      </div>
      <div className={styles.scroll}>
        <ErrorNote error={q.error} />
        {q.isLoading && <Spinner size="small" label="Checking the tripwires…" />}
        {r && r.rows.length === 0 && (
          <Caption1 className={styles.muted}>No tripwires yet. Click New tripwire, or the eye button on any file.</Caption1>
        )}
        {r && r.rows.length > 0 && (
          <StackTable className={styles.table}>
            <thead>
              <tr>
                <th className={styles.th}>Status</th>
                <th className={styles.th}>What you&apos;re watching</th>
                <th className={styles.th}>What the app found</th>
                <th className={styles.th}>Why you set it</th>
                <th className={styles.th} aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {r.rows.map((row) => (
                <tr key={row.tripwire.id}>
                  <td className={styles.td}>
                    {row.status === 'changed' ? (
                      <Badge appearance="filled" color="danger">
                        Changed
                      </Badge>
                    ) : row.status === 'stillTrue' ? (
                      <Badge appearance="tint" color="success">
                        Still true
                      </Badge>
                    ) : (
                      <Tooltip content={row.error ?? ''} relationship="description">
                        <Badge appearance="tint" color="warning">
                          Can&apos;t check
                        </Badge>
                      </Tooltip>
                    )}
                  </td>
                  <td className={styles.td}>
                    {row.sentence}
                    {row.tripwire.createdOn && (
                      <div>
                        <Caption1 className={styles.muted}>set on {row.tripwire.createdOn}</Caption1>
                      </div>
                    )}
                  </td>
                  <td className={styles.td}>
                    {row.error ? <Caption1>{row.error}</Caption1> : <FoundCell found={row.found} label={r.before ? r.build : undefined} />}
                    {r.before && row.before && (
                      <div>
                        <Caption1 className={styles.muted}>
                          {r.before}: {row.before.text}
                        </Caption1>
                      </div>
                    )}
                  </td>
                  <td className={styles.td}>{row.tripwire.note || <Caption1 className={styles.muted}>—</Caption1>}</td>
                  <td className={styles.td}>
                    <div className={styles.badges}>
                      <Tooltip content="Edit why you set it" relationship="label">
                        <Button size="small" appearance="subtle" icon={<EditRegular />} onClick={() => setEditing(row)} />
                      </Tooltip>
                      <Tooltip content="Remove the tripwire" relationship="label">
                        <Button size="small" appearance="subtle" icon={<DeleteRegular />} onClick={() => void remove(row.tripwire.id)} />
                      </Tooltip>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </StackTable>
        )}
      </div>
      {adding && <TripwireDialog buildId={build} seed={{ file: '' }} open onClose={() => setAdding(false)} />}
      {editing && <NoteDialog row={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
