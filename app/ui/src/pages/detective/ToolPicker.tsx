// The Detective tool list: a vertical tab list in sections, each tool with a one-line hint.
import { Caption1, makeStyles, Tab, TabList, tokens } from '@fluentui/react-components';
import { TOOL_INFO, TOOL_SECTIONS, type DetectiveTool } from './tools';

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    width: '230px',
    flexShrink: 0,
    overflowY: 'auto',
    minHeight: 0,
    paddingRight: '4px',
  },
  section: {
    color: tokens.colorNeutralForeground3,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    padding: '10px 10px 2px',
  },
  tab: { justifyContent: 'flex-start', width: '100%' },
  text: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left' },
  hint: { color: tokens.colorNeutralForeground3, fontWeight: tokens.fontWeightRegular },
});

export function ToolPicker({ tool, onPick }: { tool: DetectiveTool; onPick: (t: DetectiveTool) => void }) {
  const styles = useStyles();
  return (
    <TabList
      vertical
      className={styles.root}
      selectedValue={tool}
      onTabSelect={(_, d) => onPick(d.value as DetectiveTool)}
      aria-label="Tool"
    >
      {TOOL_SECTIONS.filter((s) => s.tools.length > 0).map((s) => [
        <Caption1 key={`s-${s.id}`} className={styles.section} role="presentation">
          {s.label}
        </Caption1>,
        ...s.tools.map((t) => (
          <Tab key={t} value={t} className={styles.tab} data-help={`detective-tool-${t}`} data-tour={`detective-tool-${t}`}>
            <span className={styles.text}>
              <span>{TOOL_INFO[t].label}</span>
              <Caption1 className={styles.hint}>{TOOL_INFO[t].hint}</Caption1>
            </span>
          </Tab>
        )),
      ])}
    </TabList>
  );
}
