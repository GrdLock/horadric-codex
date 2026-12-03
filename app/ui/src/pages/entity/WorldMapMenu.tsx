// The map button in a World's header: "Open this world", and "Show where the portal stands" for each portal
// into it (read from the same entrances as its "How do I get in?" tab, when the menu opens).
import { useState } from 'react';
import {
  Button,
  Menu,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Tooltip,
} from '@fluentui/react-components';
import { MapRegular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { entityLogic, type RefTarget } from '../../api';
import { markerPortalOnMap, portalOnMap, worldOnMap } from '../../map/links';
import type { MapSearch } from '../MapPage';

const MAX_ITEMS = 12;

const nameOf = (t: RefTarget | null) => t?.display ?? t?.name ?? (t?.sno != null ? `SNO ${t.sno}` : '?');

export function WorldMapMenu({ buildId, world }: { buildId: string; world: number }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { data, isLoading } = useQuery({
    queryKey: ['logic', buildId, world],
    queryFn: () => entityLogic(buildId, world),
    enabled: open,
  });
  const items: { key: string; label: string; search: MapSearch }[] = [];
  if (data?.kind === 'world') {
    for (const p of data.portals) {
      const search = portalOnMap(buildId, p);
      if (search) items.push({ key: `gm${p.index}`, label: `#${p.index} · ${nameOf(p.actor)} in ${nameOf(p.fromWorld)}`, search });
    }
    for (const m of data.markerPortals) {
      const search = markerPortalOnMap(buildId, m);
      if (search) items.push({ key: `ms${m.markerSet.id}-${m.nid}`, label: `${m.markerSet.name} #${m.nid}`, search });
    }
  }
  const go = (search: MapSearch) => void navigate({ to: '/map', search });
  return (
    <Menu open={open} onOpenChange={(_, d) => setOpen(d.open)}>
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content="Open this world, or show where a portal into it stands" relationship="description">
          <Button appearance="subtle" icon={<MapRegular />} aria-label="World map" />
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuItem onClick={() => go(worldOnMap(buildId, world))}>Open this world</MenuItem>
          <MenuGroup>
            <MenuGroupHeader>Show where the portal stands</MenuGroupHeader>
            {isLoading || !data ? (
              <MenuItem disabled>Reading the entrances…</MenuItem>
            ) : items.length === 0 ? (
              <MenuItem disabled>No portal into this world stands on a map</MenuItem>
            ) : (
              items.slice(0, MAX_ITEMS).map((i) => (
                <MenuItem key={i.key} onClick={() => go(i.search)}>
                  {i.label}
                </MenuItem>
              ))
            )}
            {items.length > MAX_ITEMS && <MenuItem disabled>+{items.length - MAX_ITEMS} more on “How do I get in?”</MenuItem>}
          </MenuGroup>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
