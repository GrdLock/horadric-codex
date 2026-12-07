// A condition as an indented tree of plain-English tests. Groups read "All of / Any of / At least N of";
// a reference to another Condition file can be opened in place.
import { useState } from 'react';
import {
  Badge,
  Button,
  Caption1,
  makeStyles,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Spinner,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { ChevronDownRegular, ChevronRightRegular, TextBulletListTreeRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { conditionTrees, type CondNode, type JsonLink, type RefTarget } from '../../../api';
import { LinkChip, Sentence, TargetChip, useLogic } from './Sentence';

/** How deep referenced conditions open inside one another. */
const MAX_NESTING = 6;

const useStyles = makeStyles({
  list: { listStyleType: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '2px' },
  children: {
    listStyleType: 'none',
    margin: '2px 0 2px 9px',
    padding: '0 0 0 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    borderLeft: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: '4px',
    rowGap: '2px',
    minHeight: '26px',
    lineHeight: '22px',
  },
  group: { color: tokens.colorNeutralForeground2, fontWeight: tokens.fontWeightSemibold },
  untemplated: { fontStyle: 'italic' },
  fields: {
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr)',
    columnGap: '12px',
    margin: '0 0 4px 0',
    padding: '4px 8px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorSubtleBackgroundHover,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
  },
  fieldKey: { color: tokens.colorNeutralForeground3 },
  fieldValue: { overflowWrap: 'anywhere' },
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
  surface: { maxWidth: '640px', maxHeight: '60vh', overflow: 'auto' },
  popHead: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' },
});

/** The tree of one Condition file, loaded on demand. */
function LoadedCondition({ sno, depth }: { sno: number; depth: number }) {
  const styles = useStyles();
  const { buildId } = useLogic();
  const { data, isLoading, error } = useQuery({
    queryKey: ['conditionTree', buildId, sno],
    queryFn: async () => (await conditionTrees(buildId, [sno]))[0] ?? null,
  });
  if (isLoading) return <Spinner size="extra-tiny" label="Reading the condition…" labelPosition="after" />;
  if (error) return <Caption1 className={styles.error}>{String(error)}</Caption1>;
  if (!data?.view) return <Caption1 className={styles.muted}>{data?.error ?? 'This condition is not in this build.'}</Caption1>;
  if (data.view.roots.length === 0) return <Caption1 className={styles.muted}>Empty condition (always true).</Caption1>;
  return <ConditionTree nodes={data.view.roots} depth={depth} />;
}

function Node({ node, depth }: { node: CondNode; depth: number }) {
  const styles = useStyles();
  const { showFields } = useLogic();
  const [open, setOpen] = useState(false);
  const isGroup = node.kind !== 'leaf' && node.kind !== 'ref';
  const refLink = node.kind === 'ref' ? node.parts.find((p) => p.t === 'link') : undefined;
  const refSno = refLink && refLink.t === 'link' && refLink.link.status === 'ok' ? refLink.link.sno : null;
  const canOpen = refSno !== null && depth < MAX_NESTING;
  return (
    <li>
      <div className={styles.row}>
        {canOpen && (
          <Button
            size="small"
            appearance="transparent"
            icon={open ? <ChevronDownRegular /> : <ChevronRightRegular />}
            aria-label={open ? 'Hide this condition' : 'Show this condition'}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          />
        )}
        {node.negate && !node.negationInText && (
          <Badge size="small" appearance="filled" color="danger">
            NOT
          </Badge>
        )}
        <span className={isGroup ? styles.group : node.templated ? undefined : styles.untemplated}>
          <Sentence parts={node.parts} />
        </span>
        {!node.templated && (
          <Tooltip content={`No template for ${node.ty} yet; shown by name with its fields.`} relationship="description">
            <Caption1 className={styles.muted} tabIndex={0}>
              (by name)
            </Caption1>
          </Tooltip>
        )}
      </div>
      {showFields && node.kind === 'leaf' && node.fields.length > 0 && (
        <div className={styles.fields}>
          <span className={styles.fieldKey}>__type__</span>
          <span className={styles.fieldValue}>{node.ty}</span>
          {node.fields.map(([k, v]) => (
            <FieldRow key={k} k={k} v={v} />
          ))}
        </div>
      )}
      {node.children.length > 0 && <ConditionTree nodes={node.children} depth={depth} nested />}
      {open && refSno !== null && (
        <div className={styles.children}>
          <LoadedCondition sno={refSno} depth={depth + 1} />
        </div>
      )}
    </li>
  );
}

function FieldRow({ k, v }: { k: string; v: string }) {
  const styles = useStyles();
  return (
    <>
      <span className={styles.fieldKey}>{k}</span>
      <span className={styles.fieldValue}>{v}</span>
    </>
  );
}

export function ConditionTree({ nodes, depth = 0, nested = false }: { nodes: CondNode[]; depth?: number; nested?: boolean }) {
  const styles = useStyles();
  return (
    <ul className={nested ? styles.children : styles.list} data-tour={nested || depth > 0 ? undefined : 'condition-tree'}>
      {nodes.map((n, i) => (
        <Node key={i} node={n} depth={depth} />
      ))}
    </ul>
  );
}

/** A Condition file as a chip, with a button that shows its tree in a popover (for tables and lists). */
export function ConditionChip({ link, target, role }: { link?: JsonLink; target?: RefTarget; role?: string }) {
  const styles = useStyles();
  const sno = link?.sno ?? target?.sno ?? null;
  const ok = (link?.status ?? target?.status) === 'ok';
  const chip = link ? <LinkChip link={link} /> : target ? <TargetChip target={target} /> : null;
  return (
    <span className={styles.row}>
      {role && <Caption1 className={styles.muted}>{role}</Caption1>}
      {chip}
      {sno !== null && ok && (
        <Popover withArrow positioning="below-start">
          <PopoverTrigger disableButtonEnhancement>
            <Tooltip content="Read this condition" relationship="label">
              <Button size="small" appearance="subtle" icon={<TextBulletListTreeRegular />} />
            </Tooltip>
          </PopoverTrigger>
          <PopoverSurface className={styles.surface}>
            <div className={styles.popHead}>{chip}</div>
            <LoadedCondition sno={sno} depth={1} />
          </PopoverSurface>
        </Popover>
      )}
    </span>
  );
}
