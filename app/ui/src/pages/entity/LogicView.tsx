// "Logic": a Condition in plain English, a Quest's flow, a World's entrances, or the conditions inside any
// other file. Names marked "?" are inferred; hovering any name shows the raw value and where the name came
// from, and Settings → Enum names lets you rename them.
import { useState } from 'react';
import { Body1, Caption1, makeStyles, Spinner, Subtitle2, Switch, tokens } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { entityLogic, type LogicKind } from '../../api';
import { ConditionChip, ConditionTree } from './logic/ConditionTree';
import { EntrancesView } from './logic/Entrances';
import { QuestFlowView } from './logic/QuestFlow';
import { LogicContext } from './logic/Sentence';
import { useBuildLabel } from '../../builds';
import { AddToNotebook } from '../../notebooks/AddToNotebook';
import { entityLogicText } from '../../notebooks/api';

const useStyles = makeStyles({
  wrap: { display: 'flex', flexDirection: 'column', gap: '14px', overflow: 'auto', flex: '1 1 auto', minHeight: 0, paddingRight: '4px' },
  toolbar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px' },
  muted: { color: tokens.colorNeutralForeground3 },
  section: { display: 'flex', flexDirection: 'column', gap: '6px' },
  path: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2 },
  refs: { display: 'flex', flexDirection: 'column', gap: '4px' },
});

/** The tab's name for each kind of view. */
export const LOGIC_TAB_LABEL: Record<LogicKind, string> = {
  condition: 'Logic',
  quest: 'Quest flow',
  world: 'How do I get in?',
  inline: 'Conditions',
};

export function LogicView({
  buildId,
  sno,
  name,
  onOpen,
}: {
  buildId: string;
  sno: number;
  /** The file's title, for notebook blocks. */
  name?: string;
  onOpen: (sno: number) => void;
}) {
  const styles = useStyles();
  const [showFields, setShowFields] = useState(false);
  const buildLabel = useBuildLabel(buildId);
  const { data, isLoading, error } = useQuery({
    queryKey: ['logic', buildId, sno],
    queryFn: () => entityLogic(buildId, sno),
  });
  if (isLoading) return <Spinner size="small" label="Reading the logic…" />;
  if (error) return <Body1>{String(error)}</Body1>;
  if (!data) return <Body1 className={styles.muted}>This file has no logic view.</Body1>;

  const unknown = data.kind === 'world' ? [] : data.unknownTypes;
  const blockTitle = `${LOGIC_TAB_LABEL[data.kind]}: ${name ?? `SNO ${sno}`}`;
  const addLogic = async () => {
    const text = await entityLogicText(buildId, sno);
    if (!text) throw new Error('This file has no logic to add.');
    return [{ type: 'logic' as const, title: blockTitle, text, source: { build: buildId, buildLabel, sno } }];
  };
  const hasTrees = data.kind === 'condition' || data.kind === 'inline';
  let body;
  switch (data.kind) {
    case 'condition':
      body =
        data.roots.length === 0 ? (
          <Body1 className={styles.muted}>This condition has no tests, so it is always true.</Body1>
        ) : (
          <ConditionTree nodes={data.roots} />
        );
      break;
    case 'quest':
      body = <QuestFlowView flow={data} />;
      break;
    case 'world':
      body = <EntrancesView data={data} world={sno} />;
      break;
    case 'inline':
      body = (
        <>
          {data.inline.length === 0 && data.referenced.length === 0 && (
            <Body1 className={styles.muted}>No conditions were found in this file.</Body1>
          )}
          {data.inline.map((c) => (
            <section key={c.path} className={styles.section}>
              <span className={styles.path}>{c.path}</span>
              <ConditionTree nodes={c.nodes} />
            </section>
          ))}
          {data.referenced.length > 0 && (
            <section className={styles.section}>
              <Subtitle2>Condition files it uses</Subtitle2>
              <div className={styles.refs}>
                {data.referenced.map((r) => (
                  <span key={r.target.sno ?? r.paths[0]} className={styles.toolbar}>
                    <ConditionChip target={r.target} />
                    <span className={styles.path}>{r.paths.join(', ')}</span>
                  </span>
                ))}
              </div>
            </section>
          )}
        </>
      );
      break;
  }

  return (
    <LogicContext.Provider value={{ buildId, onOpen, showFields }}>
      <div className={styles.wrap}>
        <div className={styles.toolbar} data-help="entity-logic-toolbar">
          {hasTrees && <Switch label="Show fields" checked={showFields} onChange={(_, d) => setShowFields(d.checked)} />}
          {hasTrees && (
            <Caption1 className={styles.muted}>
              Names with a ? are inferred from how the data uses them; hover a name for its value.
            </Caption1>
          )}
          <AddToNotebook size="small" tour="logic-notebook" newTitle={blockTitle} make={addLogic} />
        </div>
        {body}
        {unknown.length > 0 && (
          <Caption1 className={styles.muted}>No template yet for {unknown.join(', ')}; shown by name with their fields.</Caption1>
        )}
      </div>
    </LogicContext.Provider>
  );
}
