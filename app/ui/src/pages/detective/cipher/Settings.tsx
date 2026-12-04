// The settings of each cipher method, written as sentences. Every setting has "Try all", which makes the run test
// every choice it has.
import type { ReactNode } from 'react';
import { Button, Caption1, Checkbox, Input, makeStyles, Select, Textarea, tokens } from '@fluentui/react-components';
import { AddRegular, DismissRegular } from '@fluentui/react-icons';
import {
  NUM_READINGS,
  REORDERS,
  SWAP_MAPS,
  TAKES,
  UNITS,
  range,
  same,
  type BookSettings,
  type KeySettings,
  type ListSettings,
  type Method,
  type NumberSettings,
  type Step,
  type SwapSettings,
  type Unit,
  type WalkSettings,
} from './model';

const useStyles = makeStyles({
  rows: { display: 'flex', flexDirection: 'column', gap: '6px' },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', minHeight: '32px' },
  small: { width: '72px' },
  mid: { width: '160px' },
  wide: { minWidth: '260px', flex: '1 1 260px' },
  muted: { color: tokens.colorNeutralForeground3 },
  step: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    padding: '4px 8px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackground,
  },
});

/** One setting: a sentence, the choice, and Try all. */
export function Choice<T>({
  sentence,
  after,
  options,
  value,
  onChange,
}: {
  sentence: ReactNode;
  after?: ReactNode;
  options: { value: T; label: string }[];
  value: T[];
  onChange: (v: T[]) => void;
}) {
  const styles = useStyles();
  const all = value.length > 1 && value.length >= options.length;
  const at = Math.max(0, options.findIndex((o) => value.length > 0 && same(o.value, value[0])));
  return (
    <div className={styles.row}>
      <span>{sentence}</span>
      {all ? (
        <Caption1 className={styles.muted}>every choice ({options.length})</Caption1>
      ) : (
        <Select
          size="small"
          aria-label={typeof sentence === 'string' ? sentence : undefined}
          value={String(at)}
          onChange={(_, d) => onChange([options[Number(d.value)].value])}
        >
          {options.map((o, i) => (
            <option key={i} value={i}>
              {o.label}
            </option>
          ))}
        </Select>
      )}
      {after}
      <Checkbox
        label="Try all"
        checked={all}
        onChange={(_, d) => onChange(d.checked ? options.map((o) => o.value) : [options[at].value])}
      />
    </div>
  );
}

/** A number setting: one value, or with Try all a range of them. */
export function NumberChoice({
  sentence,
  after,
  value,
  onChange,
  tryFrom,
  tryTo,
  step = 1,
  min,
}: {
  sentence: ReactNode;
  after?: ReactNode;
  value: number[];
  onChange: (v: number[]) => void;
  tryFrom: number;
  tryTo: number;
  step?: number;
  min?: number;
}) {
  const styles = useStyles();
  const many = value.length > 1;
  const from = value[0] ?? tryFrom;
  const to = value[value.length - 1] ?? tryTo;
  const stepOf = many ? Math.abs((value[1] ?? from + step) - from) || step : step;
  const num = (s: string, d: number) => {
    const n = Number(s);
    return Number.isFinite(n) && s.trim() !== '' ? (min !== undefined ? Math.max(min, n) : n) : d;
  };
  return (
    <div className={styles.row}>
      <span>{sentence}</span>
      {many ? (
        <>
          <Input size="small" className={styles.small} aria-label="From" value={String(from)} onChange={(_, d) => onChange(range(num(d.value, from), to, stepOf))} />
          <span>to</span>
          <Input size="small" className={styles.small} aria-label="To" value={String(to)} onChange={(_, d) => onChange(range(from, num(d.value, to), stepOf))} />
          <span>every</span>
          <Input size="small" className={styles.small} aria-label="Step" value={String(stepOf)} onChange={(_, d) => onChange(range(from, to, num(d.value, stepOf)))} />
          <Caption1 className={styles.muted}>({value.length} values)</Caption1>
        </>
      ) : (
        <Input size="small" className={styles.small} aria-label={typeof sentence === 'string' ? sentence : undefined} value={String(from)} onChange={(_, d) => onChange([num(d.value, from)])} />
      )}
      {after}
      <Checkbox label="Try all" checked={many} onChange={(_, d) => onChange(d.checked ? range(tryFrom, tryTo, step) : [from])} />
    </div>
  );
}

const YES_NO = (yes: string, no: string) => [
  { value: true, label: yes },
  { value: false, label: no },
];

function BookFields({ m, set, parts }: { m: BookSettings; set: (p: Partial<BookSettings>) => void; parts: number }) {
  const styles = useStyles();
  const n = Math.max(1, Math.min(6, parts || 3));
  const meaning: Unit[] = m.meanings[0] ?? (['line', 'word', 'letter'].slice(0, n) as Unit[]);
  const allMeanings = m.meanings.length === 0;
  return (
    <div className={styles.rows}>
      <div className={styles.row}>
        <span>Each code has {n} part{n === 1 ? '' : 's'}:</span>
        {allMeanings ? (
          <Caption1 className={styles.muted}>every way of naming them, from the largest unit to the smallest</Caption1>
        ) : (
          Array.from({ length: n }, (_, k) => (
            <Select
              key={k}
              size="small"
              aria-label={`Part ${k + 1} is the`}
              value={meaning[k] ?? 'ignore'}
              onChange={(_, d) => {
                const next = Array.from({ length: n }, (_, j) => meaning[j] ?? 'ignore') as Unit[];
                next[k] = d.value as Unit;
                set({ meanings: [next] });
              }}
            >
              {UNITS.map((u) => (
                <option key={u.value} value={u.value}>
                  {k + 1}: {u.label}
                </option>
              ))}
            </Select>
          ))
        )}
        <Checkbox label="Try all" checked={allMeanings} onChange={(_, d) => set({ meanings: d.checked ? [] : [meaning.slice(0, n)] })} />
      </div>
      <Choice sentence="When the last part isn't a letter, take" options={TAKES} value={m.take} onChange={(take) => set({ take })} />
      <Choice sentence="Count from" options={[{ value: 1, label: '1' }, { value: 0, label: '0' }]} value={m.base} onChange={(base) => set({ base })} />
      <Choice sentence="Count from the" options={YES_NO('bottom (the end)', 'top')} value={m.fromEnd} onChange={(fromEnd) => set({ fromEnd })} />
      <NumberChoice
        sentence="Lines are re-wrapped at (0 = as stored)"
        after={<span>characters</span>}
        value={m.wrap}
        onChange={(wrap) => set({ wrap })}
        tryFrom={0}
        tryTo={80}
        step={10}
        min={0}
      />
      <Choice sentence="Titles at the top of a page" options={YES_NO('are skipped', 'are counted')} value={m.skipTitles} onChange={(skipTitles) => set({ skipTitles })} />
      <Choice sentence="Blank lines" options={YES_NO('are skipped', 'are counted')} value={m.skipBlank} onChange={(skipBlank) => set({ skipBlank })} />
      <Choice sentence="Punctuation" options={YES_NO('is skipped', 'is counted')} value={m.skipPunct} onChange={(skipPunct) => set({ skipPunct })} />
      <NumberChoice sentence="The last pointer may be off by" value={m.tolerance} onChange={(tolerance) => set({ tolerance })} tryFrom={0} tryTo={2} min={0} />
    </div>
  );
}

function KeyFields({ m, set }: { m: KeySettings; set: (p: Partial<KeySettings>) => void }) {
  const styles = useStyles();
  return (
    <div className={styles.rows}>
      <Choice
        sentence="Each code counts as"
        options={[
          { value: 'asIs' as const, label: 'its number' },
          { value: 'digitSum' as const, label: 'the sum of its digits' },
        ]}
        value={m.value}
        onChange={(value) => set({ value })}
      />
      <Choice
        sentence="The letter is"
        options={[
          { value: 'subtract' as const, label: 'the code minus the key letter' },
          { value: 'add' as const, label: 'the code plus the key letter' },
          { value: 'beaufort' as const, label: 'the key letter minus the code (Beaufort)' },
        ]}
        value={m.combine}
        onChange={(combine) => set({ combine })}
      />
      <Choice sentence="Letters count from" options={[{ value: 1, label: 'A = 1' }, { value: 0, label: 'A = 0' }]} value={m.base} onChange={(base) => set({ base })} />
      <div className={styles.row}>
        <span>The alphabet is</span>
        <Input size="small" className={styles.wide} aria-label="Alphabet" value={m.alphabet[0] ?? ''} onChange={(_, d) => set({ alphabet: [d.value.toUpperCase()] })} />
      </div>
      <Choice sentence="Values past the end" options={YES_NO('wrap around', 'read as ?')} value={m.wrap} onChange={(wrap) => set({ wrap })} />
      <div className={styles.row}>
        <span>The key starts at letter</span>
        {m.start === null ? (
          <Caption1 className={styles.muted}>every position of every text</Caption1>
        ) : (
          <Input size="small" className={styles.small} aria-label="Key start" value={String(m.start)} onChange={(_, d) => set({ start: Math.max(0, Number(d.value) || 0) })} />
        )}
        <Checkbox label="Try all" checked={m.start === null} onChange={(_, d) => set({ start: d.checked ? null : 0 })} />
      </div>
    </div>
  );
}

function SwapFields({ m, set }: { m: SwapSettings; set: (p: Partial<SwapSettings>) => void }) {
  const styles = useStyles();
  const square = m.map.some((x) => x === 'square5' || x === 'square6');
  return (
    <div className={styles.rows}>
      <Choice sentence="Numbers become letters by" options={SWAP_MAPS} value={m.map} onChange={(map) => set({ map })} />
      {square && (
        <div className={styles.row}>
          <span>Squares start with the keywords (comma-separated, blank = none)</span>
          <Input
            size="small"
            className={styles.wide}
            aria-label="Keywords"
            value={m.keyword.join(', ')}
            onChange={(_, d) => set({ keyword: d.value.split(',').map((k) => k.trim()) })}
          />
        </div>
      )}
      <NumberChoice sentence="Then shift every letter by" value={m.shift} onChange={(shift) => set({ shift })} tryFrom={0} tryTo={25} min={0} />
      <Choice sentence="Atbash (A↔Z)" options={YES_NO('yes', 'no')} value={m.atbash} onChange={(atbash) => set({ atbash })} />
      <Choice sentence="Numbers past Z" options={YES_NO('wrap around', 'read as ?')} value={m.wrap} onChange={(wrap) => set({ wrap })} />
    </div>
  );
}

function ListFields({ m, set, groups }: { m: ListSettings; set: (p: Partial<ListSettings>) => void; groups: string[] }) {
  const styles = useStyles();
  const part = (n: number) => Array.from({ length: n }, (_, i) => ({ value: i, label: `part ${i + 1}` }));
  return (
    <div className={styles.rows}>
      <div className={styles.row}>
        <span>The lists are</span>
        <Select
          size="small"
          aria-label="Lists"
          value={m.source.kind}
          onChange={(_, d) =>
            set({
              source:
                d.value === 'pasted'
                  ? { kind: 'pasted', text: '' }
                  : d.value === 'texts'
                    ? { kind: 'texts' }
                    : { kind: 'links', listGroup: 'QuestChain', itemGroup: 'Quest' },
            })
          }
        >
          <option value="pasted">my own (pasted below)</option>
          <option value="texts">the chosen texts (each a list, its rows the items)</option>
          <option value="links">files of one kind and the files each points at</option>
        </Select>
      </div>
      {m.source.kind === 'pasted' && (
        <Textarea
          aria-label="Your lists"
          placeholder={'One list per block, a blank line between blocks; the first line names the list.\nTest regions\nNorth Vale\nEast Marsh\n\nTest keeps\nOld Keep\nHigh Keep'}
          value={m.source.text}
          resize="vertical"
          onChange={(_, d) => set({ source: { kind: 'pasted', text: d.value } })}
        />
      )}
      {m.source.kind === 'links' && (
        <div className={styles.row}>
          <span>Each</span>
          <Select size="small" aria-label="List group" value={m.source.listGroup} onChange={(_, d) => m.source.kind === 'links' && set({ source: { ...m.source, listGroup: d.value } })}>
            {groups.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </Select>
          <span>file lists the</span>
          <Select size="small" aria-label="Item group" value={m.source.itemGroup} onChange={(_, d) => m.source.kind === 'links' && set({ source: { ...m.source, itemGroup: d.value } })}>
            {groups.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </Select>
          <span>files it points at</span>
        </div>
      )}
      <Choice sentence="The list is picked by" options={part(3)} value={m.listPart} onChange={(listPart) => set({ listPart })} />
      <Choice sentence="The item is picked by" options={part(3)} value={m.itemPart} onChange={(itemPart) => set({ itemPart })} />
      <Choice sentence="Count from" options={[{ value: 1, label: '1' }, { value: 0, label: '0' }]} value={m.base} onChange={(base) => set({ base })} />
      <Choice sentence="Take" options={TAKES.map((t) => (t.value.kind === 'word' ? { ...t, label: 'the whole item' } : t))} value={m.take} onChange={(take) => set({ take })} />
      <Choice
        sentence="Lists are in order"
        options={[
          { value: 'asListed' as const, label: 'as listed' },
          { value: 'byName' as const, label: 'by name' },
        ]}
        value={m.order}
        onChange={(order) => set({ order })}
      />
    </div>
  );
}

function NumberFields({ m, set }: { m: NumberSettings; set: (p: Partial<NumberSettings>) => void }) {
  const styles = useStyles();
  return (
    <div className={styles.rows}>
      <span>Read the codes as (each one checked is tried):</span>
      <div className={styles.row}>
        {NUM_READINGS.map((r, i) => (
          <Checkbox
            key={i}
            label={r.label}
            checked={m.readings.some((x) => same(x, r.value))}
            onChange={(_, d) =>
              set({ readings: d.checked ? [...m.readings, r.value] : m.readings.filter((x) => !same(x, r.value)) })
            }
          />
        ))}
      </div>
    </div>
  );
}

function WalkFields({ m, set }: { m: WalkSettings; set: (p: Partial<WalkSettings>) => void }) {
  const styles = useStyles();
  const part = [0, 1, 2].map((i) => ({ value: i, label: `part ${i + 1}` }));
  return (
    <div className={styles.rows}>
      <Choice sentence="The direction is" options={part} value={m.directionPart} onChange={(directionPart) => set({ directionPart })} />
      <Choice
        sentence="The distance is"
        after={<Caption1 className={styles.muted}>(the same part: its first digit is the direction)</Caption1>}
        options={part}
        value={m.distancePart}
        onChange={(distancePart) => set({ distancePart })}
      />
      <Choice
        sentence="Directions are"
        options={[
          { value: 'clock' as const, label: 'clock hours (12 = north)' },
          { value: 'compass4' as const, label: '4 compass points (1 = north)' },
          { value: 'compass8' as const, label: '8 compass points' },
          { value: 'compass16' as const, label: '16 compass points' },
          { value: 'degrees' as const, label: 'degrees' },
        ]}
        value={m.unit}
        onChange={(unit) => set({ unit })}
      />
      <Choice
        sentence="North is"
        options={[
          { value: 'mapUp' as const, label: 'up on the map' },
          { value: 'plusX' as const, label: '+x' },
          { value: 'minusX' as const, label: '−x' },
          { value: 'plusY' as const, label: '+y' },
          { value: 'minusY' as const, label: '−y' },
        ]}
        value={m.north}
        onChange={(north) => set({ north })}
      />
      <Choice sentence="Directions turn" options={YES_NO('clockwise', 'anticlockwise')} value={m.clockwise} onChange={(clockwise) => set({ clockwise })} />
      <NumberChoice sentence="One step of distance is" after={<span>metres</span>} value={m.scale} onChange={(scale) => set({ scale })} tryFrom={1} tryTo={10} min={0.01} />
      <Choice sentence="Each walk starts" options={YES_NO('where the last one ended', "at its own code's place")} value={m.chain} onChange={(chain) => set({ chain })} />
      {!m.start && <Caption1 className={styles.muted}>Codes need places: take them from a pin layer (step 1), or walks start at the first place found.</Caption1>}
    </div>
  );
}

export function MethodFields({ method, onChange, parts, groups }: { method: Method; onChange: (m: Method) => void; parts: number; groups: string[] }) {
  const set = (p: object) => onChange({ ...method, ...p } as Method);
  switch (method.kind) {
    case 'book':
      return <BookFields m={method} set={set} parts={parts} />;
    case 'runningKey':
      return <KeyFields m={method} set={set} />;
    case 'letterSwap':
      return <SwapFields m={method} set={set} />;
    case 'listLookup':
      return <ListFields m={method} set={set} groups={groups} />;
    case 'numbers':
      return <NumberFields m={method} set={set} />;
    case 'mapWalk':
      return <WalkFields m={method} set={set} />;
  }
}

export const STEP_KINDS: { value: Step['kind']; label: string; make: () => Step }[] = [
  { value: 'reorder', label: 'Reorder the codes', make: () => ({ kind: 'reorder', how: [{ kind: 'ascending' }] }) },
  { value: 'add', label: 'Add a number', make: () => ({ kind: 'add', k: [1] }) },
  { value: 'multiply', label: 'Multiply by a number', make: () => ({ kind: 'multiply', k: [2] }) },
  { value: 'modulo', label: 'Keep the remainder', make: () => ({ kind: 'modulo', m: [26] }) },
  { value: 'digitSum', label: 'Sum the digits', make: () => ({ kind: 'digitSum' }) },
  { value: 'reverseDigits', label: 'Reverse the digits', make: () => ({ kind: 'reverseDigits' }) },
  { value: 'gaps', label: 'Gaps between codes', make: () => ({ kind: 'gaps' }) },
  { value: 'sums', label: 'Running sums', make: () => ({ kind: 'sums' }) },
  { value: 'flatten', label: 'Every part a code', make: () => ({ kind: 'flatten' }) },
  { value: 'regroup', label: 'Regroup the parts', make: () => ({ kind: 'regroup', n: [2] }) },
  { value: 'reverseParts', label: 'Reverse the parts', make: () => ({ kind: 'reverseParts' }) },
];

function StepFields({ step, onChange }: { step: Step; onChange: (s: Step) => void }) {
  switch (step.kind) {
    case 'reorder':
      return <Choice sentence="Reorder:" options={REORDERS} value={step.how} onChange={(how) => onChange({ ...step, how })} />;
    case 'add':
      return <NumberChoice sentence="Add" value={step.k} onChange={(k) => onChange({ ...step, k })} tryFrom={-5} tryTo={5} />;
    case 'multiply':
      return <NumberChoice sentence="Multiply by" value={step.k} onChange={(k) => onChange({ ...step, k })} tryFrom={2} tryTo={9} />;
    case 'modulo':
      return <NumberChoice sentence="Keep the remainder after dividing by" value={step.m} onChange={(m) => onChange({ ...step, m })} tryFrom={2} tryTo={36} min={1} />;
    case 'regroup':
      return <NumberChoice sentence="Regroup all parts, this many to a code:" value={step.n} onChange={(n) => onChange({ ...step, n })} tryFrom={1} tryTo={4} min={1} />;
    default:
      return <span>{STEP_KINDS.find((k) => k.value === step.kind)?.label}</span>;
  }
}

/** A chain of small steps applied to the codes before the method reads them. */
export function StepsEditor({ steps, onChange }: { steps: Step[]; onChange: (s: Step[]) => void }) {
  const styles = useStyles();
  return (
    <div className={styles.rows}>
      {steps.map((s, i) => (
        <div key={i} className={styles.step}>
          <Caption1 className={styles.muted}>{i + 1}.</Caption1>
          <StepFields step={s} onChange={(next) => onChange(steps.map((x, j) => (j === i ? next : x)))} />
          <Button size="small" appearance="subtle" icon={<DismissRegular />} aria-label={`Remove step ${i + 1}`} onClick={() => onChange(steps.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div className={styles.row}>
        <Select
          size="small"
          aria-label="Add a step"
          value=""
          onChange={(_, d) => {
            const k = STEP_KINDS.find((x) => x.value === d.value);
            if (k) onChange([...steps, k.make()]);
          }}
        >
          <option value="">Add a step…</option>
          {STEP_KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </Select>
        <AddRegular aria-hidden />
      </div>
    </div>
  );
}
