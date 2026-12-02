import {
  bundleIcon,
  BranchCompareFilled,
  BranchCompareRegular,
  DocumentSearchFilled,
  DocumentSearchRegular,
  FlowchartFilled,
  FlowchartRegular,
  HomeFilled,
  HomeRegular,
  ImageMultipleFilled,
  ImageMultipleRegular,
  MapFilled,
  MapRegular,
  NotebookFilled,
  NotebookRegular,
  SearchFilled,
  SearchRegular,
  SettingsFilled,
  SettingsRegular,
  type FluentIcon,
} from '@fluentui/react-icons';

export interface NavEntry {
  path: string;
  label: string;
  icon: FluentIcon;
  /** Milestone that brings the feature; absent once it ships. */
  milestone?: string;
  description: string;
}

/** Main sections, in nav order. Ctrl+1…9 jump to them in this order (Settings last). */
export const MAIN_NAV: NavEntry[] = [
  {
    path: '/',
    label: 'Home',
    icon: bundleIcon(HomeFilled, HomeRegular),
    description: 'Builds, counts per group, what changed, recent and pinned items.',
  },
  {
    path: '/search',
    label: 'Search',
    icon: bundleIcon(SearchFilled, SearchRegular),
    milestone: 'M1',
    description: 'One box for internal names, display names, string text, SNO IDs, hashes and raw numbers.',
  },
  {
    path: '/graph',
    label: 'Graph',
    icon: bundleIcon(FlowchartFilled, FlowchartRegular),
    milestone: 'M2',
    description: 'Open any file as a reference graph and expand it by depth, group and reference type.',
  },
  {
    path: '/compare',
    label: 'Compare',
    icon: bundleIcon(BranchCompareFilled, BranchCompareRegular),
    milestone: 'M3',
    description: 'Added, removed, changed and format-only files between builds, with field and text diffs.',
  },
  {
    path: '/detective',
    label: 'Detective',
    icon: bundleIcon(DocumentSearchFilled, DocumentSearchRegular),
    milestone: 'M5',
    description: 'Dangling references, files nothing references, SNO ID neighbours and raw value search.',
  },
  {
    path: '/map',
    label: 'Map',
    icon: bundleIcon(MapFilled, MapRegular),
    milestone: 'M6',
    description: 'World coordinates from global markers and marker sets, with minimap backdrops.',
  },
  {
    path: '/textures',
    label: 'Textures',
    icon: bundleIcon(ImageMultipleFilled, ImageMultipleRegular),
    milestone: 'M6',
    description: 'Textures decoded from your game install: mips, atlas frames and icons.',
  },
  {
    path: '/notebooks',
    label: 'Notebooks',
    icon: bundleIcon(NotebookFilled, NotebookRegular),
    milestone: 'M7',
    description: 'Pinned items, notes and saved investigations, exported as Markdown reports.',
  },
];

export const SETTINGS_NAV: NavEntry = {
  path: '/settings',
  label: 'Settings',
  icon: bundleIcon(SettingsFilled, SettingsRegular),
  description: 'Theme, data locations and about.',
};

export const ALL_NAV: NavEntry[] = [...MAIN_NAV, SETTINGS_NAV];
