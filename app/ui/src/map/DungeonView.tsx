// A world the server builds from tiles (no scene chunks): the tiles, content sets and entrances the client has,
// with a guessed layout for small dungeons. Every tile opens in the full 2D/3D view with its layer on.
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Subtitle2,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { DocumentRegular, LocationRegular, MapRegular } from '@fluentui/react-icons';
import type { DungeonView as Dungeon, Entrance, InteriorTile } from './api';
import { assemble, CONFIDENCE_TEXT, RULE_TEXT, type Placed } from './dungeon';

export const SERVER_JOINS = 'The server decides how these tiles are joined; showing the tiles and content the client has.';

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto', minHeight: 0, flex: '1 1 auto' },
  cards: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '8px' },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '10px 12px',
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorSubtleBackgroundHover,
  },
  row: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  name: { fontWeight: tokens.fontWeightSemibold, fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-word' },
  mono: { fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-word' },
  muted: { color: tokens.colorNeutralForeground3 },
  grow: { flex: '1 1 auto' },
  svg: { maxWidth: '100%', height: 'auto' },
  section: { display: 'flex', flexDirection: 'column', gap: '6px' },
});

const CELL = 150;

function Layout({ placed, onOpen }: { placed: Placed[]; onOpen: (t: InteriorTile) => void }) {
  const styles = useStyles();
  const xs = placed.map((p) => p.x);
  const ys = placed.map((p) => p.y);
  const [minX, maxY] = [Math.min(...xs), Math.max(...ys)];
  const w = (Math.max(...xs) - minX + 1) * CELL;
  const h = (maxY - Math.min(...ys) + 1) * CELL;
  return (
    <svg
      className={styles.svg}
      width={w + 2}
      height={h + 2}
      viewBox={`-1 -1 ${w + 2} ${h + 2}`}
      role="img"
      aria-label="Guessed layout"
    >
      {placed.map((p) => {
        const x = (p.x - minX) * CELL;
        const y = (maxY - p.y) * CELL;
        const exits = p.tile.exits ?? '';
        const mid = CELL / 2;
        const door = (d: string, x1: number, y1: number, x2: number, y2: number) =>
          exits.includes(d) && (
            <line key={d} x1={x + x1} y1={y + y1} x2={x + x2} y2={y + y2} stroke="#d9b26a" strokeWidth={4} />
          );
        return (
          <g key={p.tile.scene.sno} style={{ cursor: 'pointer' }} onClick={() => onOpen(p.tile)}>
            <title>{`${p.tile.scene.name}: open in the map`}</title>
            <rect
              x={x + 6}
              y={y + 6}
              width={CELL - 12}
              height={CELL - 12}
              rx={6}
              fill={tokens.colorNeutralBackground3}
              stroke={tokens.colorNeutralStroke1}
            />
            {door('N', mid - 16, 6, mid + 16, 6)}
            {door('S', mid - 16, CELL - 6, mid + 16, CELL - 6)}
            {door('E', CELL - 6, mid - 16, CELL - 6, mid + 16)}
            {door('W', 6, mid - 16, 6, mid + 16)}
            <foreignObject x={x + 12} y={y + 12} width={CELL - 24} height={CELL - 24}>
              <div style={{ fontSize: 11, lineHeight: 1.3, wordBreak: 'break-word', color: tokens.colorNeutralForeground1 }}>
                {p.tile.scene.name}
                {p.tile.layer && <div style={{ color: tokens.colorNeutralForeground3 }}>({p.tile.layer})</div>}
              </div>
            </foreignObject>
          </g>
        );
      })}
    </svg>
  );
}

function TileCard({
  tile,
  onOpen,
  onOpenEntity,
}: {
  tile: InteriorTile;
  onOpen: (t: InteriorTile) => void;
  onOpenEntity: (sno: number) => void;
}) {
  const styles = useStyles();
  return (
    <div className={styles.card}>
      <span className={styles.name}>{tile.scene.name}</span>
      <div className={styles.row}>
        {tile.layer ? (
          <Badge appearance="tint" color="brand">
            {tile.layer}
          </Badge>
        ) : (
          <Badge appearance="outline">bare tile</Badge>
        )}
        <Tooltip content={RULE_TEXT[tile.rule] ?? tile.rule} relationship="description">
          <Badge appearance="outline" color={tile.confidence === 'inferred' ? 'warning' : 'success'}>
            {CONFIDENCE_TEXT[tile.confidence]} · {tile.rule}
          </Badge>
        </Tooltip>
        {tile.exits && <Caption1 className={styles.muted}>exits {tile.exits.split('').join(' ')}</Caption1>}
      </div>
      <Caption1 className={styles.muted}>{tile.evidence}</Caption1>
      <div className={styles.row}>
        <Button size="small" icon={<MapRegular />} onClick={() => onOpen(tile)}>
          Open
        </Button>
        <Button size="small" appearance="subtle" icon={<DocumentRegular />} onClick={() => onOpenEntity(tile.scene.sno)}>
          Scene file
        </Button>
        {tile.layerSet && (
          <Button size="small" appearance="subtle" icon={<DocumentRegular />} onClick={() => onOpenEntity(tile.layerSet!.sno)}>
            Layer file
          </Button>
        )}
      </div>
    </div>
  );
}

function EntranceCard({
  entrance: e,
  onShow,
  onOpenEntity,
}: {
  entrance: Entrance;
  onShow: (e: Entrance) => void;
  onOpenEntity: (sno: number) => void;
}) {
  const styles = useStyles();
  const conditions = [
    e.enable && `enabled by ${e.enable.name}`,
    e.visibility && `visible with ${e.visibility.name}`,
    e.gizmo && `usable with ${e.gizmo.name}`,
  ].filter(Boolean);
  const title = e.kind === 'globalMarker' ? `Global marker #${e.index}` : (e.set?.name ?? 'Marker set');
  return (
    <div className={styles.card}>
      <span className={styles.name}>{title}</span>
      <Caption1>
        {e.fromWorld ? `In ${e.fromWorld.name}` : 'World unknown'}
        {e.pos && ` at ${e.pos[0].toFixed(1)}, ${e.pos[1].toFixed(1)}, ${e.pos[2].toFixed(1)}`}
        {e.actor && ` · ${e.actor.name}`}
      </Caption1>
      {e.kind === 'globalMarker' && e.set && <Caption1 className={styles.mono}>{e.set.name}</Caption1>}
      {conditions.length > 0 && <Caption1 className={styles.mono}>{conditions.join(' · ')}</Caption1>}
      <Caption1 className={styles.muted}>{e.evidence}</Caption1>
      <div className={styles.row}>
        {e.fromWorld && e.pos && (
          <Button size="small" icon={<LocationRegular />} onClick={() => onShow(e)}>
            Show where the portal stands
          </Button>
        )}
        {e.set && (
          <Button size="small" appearance="subtle" icon={<DocumentRegular />} onClick={() => onOpenEntity(e.set!.sno)}>
            Marker set
          </Button>
        )}
        {e.actor && (
          <Button size="small" appearance="subtle" icon={<DocumentRegular />} onClick={() => onOpenEntity(e.actor!.sno)}>
            Actor
          </Button>
        )}
      </div>
    </div>
  );
}

export function DungeonView({
  dungeon,
  onOpenTile,
  onOpenEntity,
  onShowEntrance,
}: {
  dungeon: Dungeon;
  onOpenTile: (t: InteriorTile) => void;
  onOpenEntity: (sno: number) => void;
  onShowEntrance: (e: Entrance) => void;
}) {
  const styles = useStyles();
  const placed = assemble(dungeon.interior);
  return (
    <div className={styles.root} aria-label="Dungeon">
      <div className={styles.section}>
        <Subtitle2 as="h2">Interior tiles ({dungeon.interior.length})</Subtitle2>
        {dungeon.interior.length === 0 ? (
          <Body1>
            No interior found: no tile layer is named after this world or its family, and no portal or tileset links one.
            The server builds it from tilesets the export doesn't include.
          </Body1>
        ) : (
          <>
            <MessageBar intent="info">
              <MessageBarBody>
                {placed
                  ? 'A guess from the tiles’ exits (N S E W). The server decides how these tiles are joined.'
                  : SERVER_JOINS}
              </MessageBarBody>
            </MessageBar>
            {placed && <Layout placed={placed} onOpen={onOpenTile} />}
            <div className={styles.cards}>
              {dungeon.interior.map((t) => (
                <TileCard key={`${t.scene.sno}-${t.layerSet?.sno ?? 0}`} tile={t} onOpen={onOpenTile} onOpenEntity={onOpenEntity} />
              ))}
            </div>
          </>
        )}
      </div>
      <div className={styles.section}>
        <Subtitle2 as="h2">Content sets ({dungeon.content.length})</Subtitle2>
        {dungeon.content.length === 0 ? (
          <Caption1 className={styles.muted}>No marker set is named after this world.</Caption1>
        ) : (
          <div className={styles.cards}>
            {dungeon.content.map((c) => (
              <div key={c.set.sno} className={styles.card}>
                <span className={styles.name}>{c.set.name}</span>
                <Caption1 className={styles.muted}>{c.evidence}</Caption1>
                <div className={styles.row}>
                  <Button size="small" appearance="subtle" icon={<DocumentRegular />} onClick={() => onOpenEntity(c.set.sno)}>
                    Open file
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className={styles.section}>
        <Subtitle2 as="h2">Entrances ({dungeon.entrances.length})</Subtitle2>
        {dungeon.entrances.length === 0 ? (
          <Caption1 className={styles.muted}>No global marker or marker set has a portal to this world.</Caption1>
        ) : (
          <div className={styles.cards}>
            {dungeon.entrances.map((e, i) => (
              <EntranceCard key={i} entrance={e} onShow={onShowEntrance} onOpenEntity={onOpenEntity} />
            ))}
          </div>
        )}
      </div>
      <Caption1 className={mergeClasses(styles.muted)}>
        Links follow rules/map-links.toml; a copy named map-links.toml in the app data folder replaces it.
      </Caption1>
    </div>
  );
}
