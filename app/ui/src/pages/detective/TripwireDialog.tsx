// The tripwire sentence builder ("Tell me when [the files referencing] [file] [stop being 0]") and the "Watch this"
// buttons that open it from a file, a row or a field. The expected answer is taken from the build the dialog was
// opened on; numbers and values can be changed before saving.
import { useEffect, useMemo, useState } from 'react';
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
  Dropdown,
  Field,
  Input,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  SpinButton,
  Textarea,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { EyeRegular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  tripwireCapture,
  tripwireSave,
  type Tripwire,
  type TripwireCheck,
  type TripwireKind,
  type TripwireRule,
} from '../../api';
import { useBuildLabel } from '../../builds';
import { formatCount } from '../../format';

const useStyles = makeStyles({
  sentence: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', marginBottom: '12px' },
  wide: { minWidth: '260px' },
  narrow: { width: '110px' },
  found: {
    padding: '8px 10px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    marginBottom: '12px',
  },
  values: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, whiteSpace: 'pre-wrap', maxHeight: '160px', overflow: 'auto', margin: '4px 0 0' },
  muted: { color: tokens.colorNeutralForeground3 },
});

export const KIND_TEXT: Record<TripwireKind, string> = {
  refCount: 'the files referencing',
  fieldEquals: 'a field of',
  rowList: 'a row list in',
  logicText: 'the logic of',
  labelCount: 'the labels matching a pattern in',
  fileExists: 'whether this file exists:',
};
const KINDS = Object.keys(KIND_TEXT) as TripwireKind[];
type RuleKind = TripwireRule['rule'];
const RULE_TEXT: Record<RuleKind, string> = {
  zero: 'stop being 0',
  exactly: 'change in number',
  within: 'include a file not there today',
};

/** What the dialog starts with. */
export interface TripwireSeed {
  kind?: TripwireKind;
  file: string;
  path?: string;
  row?: string;
  field?: string;
  pattern?: string;
}

/** The check the user described, before the build fills in the expected answer. */
function template(kind: TripwireKind, file: string, p: { rule: RuleKind; path: string; row: string; field: string; pattern: string; exists: boolean }): TripwireCheck {
  switch (kind) {
    case 'refCount':
      return {
        kind,
        file,
        rule: p.rule === 'zero' ? { rule: 'zero' } : p.rule === 'exactly' ? { rule: 'exactly', count: 0 } : { rule: 'within', files: [] },
      };
    case 'fieldEquals':
      return { kind, file, path: p.path, value: '' };
    case 'rowList':
      return { kind, file, row: p.row, field: p.field, entries: [] };
    case 'logicText':
      return { kind, file, text: '' };
    case 'labelCount':
      return { kind, file, pattern: p.pattern, count: 0 };
    case 'fileExists':
      return { kind, file, exists: p.exists };
  }
}

/** The ready check: what the build said, with the user's own number or value when they changed it. */
function finalCheck(captured: TripwireCheck, value: string | null, count: number | null): TripwireCheck {
  if (captured.kind === 'fieldEquals' && value !== null) return { ...captured, value };
  if (captured.kind === 'labelCount' && count !== null) return { ...captured, count };
  if (captured.kind === 'refCount' && captured.rule.rule === 'exactly' && count !== null)
    return { ...captured, rule: { rule: 'exactly', count } };
  return captured;
}

function Expected({ check }: { check: TripwireCheck }) {
  const styles = useStyles();
  let lines: string[] = [];
  let head = '';
  switch (check.kind) {
    case 'refCount':
      if (check.rule.rule === 'within') {
        head = `Today ${formatCount(check.rule.files.length)} files reference it:`;
        lines = check.rule.files;
      } else head = check.rule.rule === 'zero' ? 'Nothing references it today.' : `${formatCount(check.rule.count)} files reference it today.`;
      break;
    case 'fieldEquals':
      head = `Today it is ${check.value}.`;
      break;
    case 'rowList':
      head = check.entries.length === 0 ? 'Today the list is empty.' : `Today the list holds ${formatCount(check.entries.length)} entries:`;
      lines = check.entries;
      break;
    case 'logicText':
      head = 'Today it reads:';
      lines = check.text.split('\n');
      break;
    case 'labelCount':
      head = `Today ${formatCount(check.count)} labels match.`;
      break;
    case 'fileExists':
      head = check.exists ? 'It exists today.' : "It doesn't exist today.";
      break;
  }
  return (
    <div className={styles.found}>
      <Body1>{head}</Body1>
      {lines.length > 0 && <pre className={styles.values}>{lines.join('\n')}</pre>}
    </div>
  );
}

/** Mount it only while open: its fields start from `seed`. */
export function TripwireDialog({
  buildId,
  seed,
  open,
  onClose,
}: {
  buildId: string;
  seed: TripwireSeed;
  open: boolean;
  onClose: () => void;
}) {
  const styles = useStyles();
  const queryClient = useQueryClient();
  const buildLabel = useBuildLabel(buildId);
  const [kind, setKind] = useState<TripwireKind>(seed.kind ?? 'refCount');
  const [file, setFile] = useState(seed.file);
  const [rule, setRule] = useState<RuleKind>('zero');
  const [path, setPath] = useState(seed.path ?? '');
  const [row, setRow] = useState(seed.row ?? '');
  const [field, setField] = useState(seed.field ?? '');
  const [pattern, setPattern] = useState(seed.pattern ?? '');
  const [exists, setExists] = useState(true);
  const [note, setNote] = useState('');
  const [value, setValue] = useState<string | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const tpl = useMemo(
    () => template(kind, file.trim(), { rule, path: path.trim(), row: row.trim(), field: field.trim(), pattern: pattern.trim(), exists }),
    [kind, file, rule, path, row, field, pattern, exists],
  );
  const ready =
    tpl.file !== '' &&
    (tpl.kind !== 'fieldEquals' || tpl.path !== '') &&
    (tpl.kind !== 'rowList' || (tpl.row !== '' && tpl.field !== '')) &&
    (tpl.kind !== 'labelCount' || tpl.pattern !== '');
  const captured = useQuery({
    queryKey: ['tripwireCapture', buildId, tpl],
    queryFn: () => tripwireCapture(buildId, tpl),
    enabled: open && ready && tpl.kind !== 'fileExists',
    retry: false,
  });
  useEffect(() => {
    setValue(null);
    setCount(null);
  }, [tpl]);
  const check: TripwireCheck | undefined = tpl.kind === 'fileExists' ? tpl : captured.data && finalCheck(captured.data, value, count);

  const save = async () => {
    if (!check) return;
    setSaving(true);
    setSaveError(null);
    try {
      const tw: Tripwire = { id: '', check, note: note.trim(), created: 0, createdOn: buildLabel };
      await tripwireSave(tw);
      await queryClient.invalidateQueries({ queryKey: ['tripwires'] });
      onClose();
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: '760px' }}>
        <DialogBody>
          <DialogTitle>New tripwire</DialogTitle>
          <DialogContent>
            <div className={styles.sentence} data-help="tripwire-sentence">
              <Body1>Tell me when</Body1>
              <Dropdown
                aria-label="What to watch"
                value={KIND_TEXT[kind]}
                selectedOptions={[kind]}
                onOptionSelect={(_, d) => d.optionValue && setKind(d.optionValue as TripwireKind)}
              >
                {KINDS.map((k) => (
                  <Option key={k} value={k}>
                    {KIND_TEXT[k]}
                  </Option>
                ))}
              </Dropdown>
              <Input className={styles.wide} aria-label="File" placeholder="Group/Name or SNO" value={file} onChange={(_, d) => setFile(d.value)} />
              {kind === 'refCount' && (
                <Dropdown
                  aria-label="Rule"
                  value={RULE_TEXT[rule]}
                  selectedOptions={[rule]}
                  onOptionSelect={(_, d) => d.optionValue && setRule(d.optionValue as RuleKind)}
                >
                  {(Object.keys(RULE_TEXT) as RuleKind[]).map((r) => (
                    <Option key={r} value={r}>
                      {RULE_TEXT[r]}
                    </Option>
                  ))}
                </Dropdown>
              )}
              {kind === 'fieldEquals' && (
                <>
                  <Body1>field</Body1>
                  <Input aria-label="Field" placeholder="eType or tHeader.szName" value={path} onChange={(_, d) => setPath(d.value)} />
                  <Body1>stops being</Body1>
                  <Input
                    className={styles.narrow}
                    aria-label="Value"
                    value={value ?? (check?.kind === 'fieldEquals' ? check.value : '')}
                    onChange={(_, d) => setValue(d.value)}
                  />
                </>
              )}
              {kind === 'rowList' && (
                <>
                  <Body1>row</Body1>
                  <Input aria-label="Row" value={row} onChange={(_, d) => setRow(d.value)} />
                  <Body1>field</Body1>
                  <Input aria-label="Field" placeholder="arEntries" value={field} onChange={(_, d) => setField(d.value)} />
                  <Body1>changes</Body1>
                </>
              )}
              {kind === 'logicText' && <Body1>changes</Body1>}
              {kind === 'labelCount' && (
                <>
                  <Input aria-label="Label pattern" placeholder="Test_*" value={pattern} onChange={(_, d) => setPattern(d.value)} />
                  <Body1>stop being</Body1>
                  <SpinButton
                    className={styles.narrow}
                    aria-label="Count"
                    min={0}
                    value={count ?? (check?.kind === 'labelCount' ? check.count : 0)}
                    onChange={(_, d) => setCount(d.value ?? (d.displayValue ? Number(d.displayValue) : null))}
                  />
                </>
              )}
              {kind === 'fileExists' && (
                <Dropdown
                  aria-label="Change"
                  value={exists ? 'it disappears' : 'it appears'}
                  selectedOptions={[exists ? 'gone' : 'appears']}
                  onOptionSelect={(_, d) => setExists(d.optionValue === 'gone')}
                >
                  <Option value="gone">it disappears</Option>
                  <Option value="appears">it appears</Option>
                </Dropdown>
              )}
            </div>
            {kind === 'refCount' && rule === 'exactly' && check?.kind === 'refCount' && check.rule.rule === 'exactly' && (
              <Field label="Expected number of files" style={{ marginBottom: '12px' }}>
                <SpinButton min={0} value={count ?? check.rule.count} onChange={(_, d) => setCount(d.value ?? null)} />
              </Field>
            )}
            {captured.isFetching && <Spinner size="tiny" label={`Reading ${buildLabel}…`} labelPosition="after" />}
            {captured.error && (
              <MessageBar intent="warning">
                <MessageBarBody>{String(captured.error)}</MessageBarBody>
              </MessageBar>
            )}
            {check && <Expected check={check} />}
            <Caption1 className={styles.muted}>
              The expected answer comes from {buildLabel}. Tripwires are checked on the newest build after every index, and
              on the Tripwires page.
            </Caption1>
            <Field label="Why you set it" style={{ marginTop: '12px' }}>
              <Textarea value={note} onChange={(_, d) => setNote(d.value)} resize="vertical" />
            </Field>
            {saveError && (
              <MessageBar intent="error">
                <MessageBarBody>{saveError}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button appearance="primary" disabled={!check || saving} onClick={() => void save()}>
              Save tripwire
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** "Watch this": opens the tripwire builder for a file, a row or a field. */
export function WatchThis({
  buildId,
  seed,
  size = 'medium',
  label,
  tour,
}: {
  buildId: string;
  seed: TripwireSeed;
  size?: 'small' | 'medium';
  label?: string;
  /** The button's `data-tour` value, for the guided tours. */
  tour?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip content="Watch this: set a tripwire" relationship="label">
        <Button
          size={size}
          appearance="subtle"
          icon={<EyeRegular />}
          data-tour={tour}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(true);
          }}
        >
          {label}
        </Button>
      </Tooltip>
      {open && <TripwireDialog buildId={buildId} seed={seed} open={open} onClose={() => setOpen(false)} />}
    </>
  );
}
