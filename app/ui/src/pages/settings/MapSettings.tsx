// Settings → Map: which view a map opens in, 3D quality, and the game install used for the selected build.
import { useState, type ReactNode } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Field,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Radio,
  RadioGroup,
  Slider,
  Switch,
  tokens,
} from '@fluentui/react-components';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useBuilds } from '../../builds';
import { mapInstalls, mapSetInstall, pickInstallFolder, type InstallInfo, type MapInstalls } from '../../map/api';
import { useMapPrefs, type MapPrefs } from '../../map/prefs';

const useStyles = makeStyles({
  box: { display: 'flex', flexDirection: 'column', gap: '12px' },
  install: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '10px 12px',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  path: { fontFamily: tokens.fontFamilyMonospace, wordBreak: 'break-all' },
  muted: { color: tokens.colorNeutralForeground3 },
  slider: { display: 'flex', alignItems: 'center', gap: '8px', maxWidth: '420px' },
  sliderInput: { flex: '1 1 auto', minWidth: '200px' },
});

function versionText(info: InstallInfo): string {
  return [info.product, info.version, info.branch].filter(Boolean).join(' · ') || 'unknown version';
}

function InstallRow({ info, badge, actions }: { info: InstallInfo; badge?: ReactNode; actions?: ReactNode }) {
  const styles = useStyles();
  return (
    <div className={styles.install}>
      <div className={styles.row}>
        <Body1 className={styles.path}>{info.path}</Body1>
        {badge}
      </div>
      <Caption1 className={info.error ? undefined : styles.muted}>{info.error ?? versionText(info)}</Caption1>
      {actions && <div className={styles.row}>{actions}</div>}
    </div>
  );
}

function InstallPicker({ buildId, buildLabel }: { buildId: string; buildLabel: string }) {
  const styles = useStyles();
  const client = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const { data } = useQuery({ queryKey: ['map-installs', buildId], queryFn: () => mapInstalls(buildId) });

  const save = async (path: string | null) => {
    setError(null);
    try {
      const next: MapInstalls = await mapSetInstall(buildId, path);
      client.setQueryData(['map-installs', buildId], next);
      // Areas read their scenery from the old install (minimaps reset on the install path by themselves).
      await client.invalidateQueries({
        predicate: (q) => (q.queryKey[0] === 'map-area' || q.queryKey[0] === 'map-instances') && q.queryKey[1] === buildId,
      });
    } catch (e) {
      setError(String(e));
    }
  };
  const choose = async () => {
    try {
      const path = await pickInstallFolder();
      if (path) await save(path);
    } catch (e) {
      setError(String(e));
    }
  };

  const current = data?.current ?? null;
  const others = (data?.detected ?? []).filter((d) => d.path !== current?.install.path);
  const badge =
    current &&
    (current.install.error ? (
      <Badge appearance="tint" color="danger">
        Can't be read
      </Badge>
    ) : current.versionMatch ? (
      <Badge appearance="tint" color="success">
        Matches this build
      </Badge>
    ) : current.install.version && data?.buildVersion ? (
      <Badge appearance="tint" color="warning">
        Different version
      </Badge>
    ) : (
      <Badge appearance="tint" color="warning">
        Can't check version
      </Badge>
    ));

  return (
    <Field
      label={`Game install for “${buildLabel}”`}
      hint={`Only read, never changed. Minimap backdrops, static scenery and the 3D view need it. ${data?.buildVersion ? `This build is ${data.buildVersion}.` : 'This build has no version file (buildVersion.txt), so the install can’t be checked against it.'}`}
    >
      <div className={styles.box}>
        {current ? (
          <InstallRow
            info={current.install}
            badge={
              <>
                {badge}
                {current.choice === 'chosen' && <Badge appearance="outline">Chosen</Badge>}
              </>
            }
            actions={
              <>
                <Button size="small" onClick={() => void choose()}>
                  Choose folder…
                </Button>
                {current.choice === 'chosen' && (
                  <Button size="small" appearance="subtle" onClick={() => void save(null)}>
                    Detect automatically
                  </Button>
                )}
              </>
            }
          />
        ) : (
          <div className={styles.row}>
            <Body1 className={styles.muted}>No Diablo IV install found for this build.</Body1>
            <Button size="small" onClick={() => void choose()}>
              Choose folder…
            </Button>
          </div>
        )}
        {others.length > 0 && (
          <>
            <Caption1 className={styles.muted}>Also found on this PC</Caption1>
            {others.map((info) => (
              <InstallRow
                key={info.path}
                info={info}
                actions={
                  !info.error && (
                    <Button size="small" onClick={() => void save(info.path)}>
                      Use this one
                    </Button>
                  )
                }
              />
            ))}
          </>
        )}
        {error && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
      </div>
    </Field>
  );
}

export function MapSettings() {
  const styles = useStyles();
  const [prefs, setPrefs] = useMapPrefs();
  const { selected } = useBuilds();
  return (
    <div className={styles.box}>
      <Field label="Open areas in">
        <RadioGroup
          layout="horizontal"
          value={prefs.defaultView}
          onChange={(_, d) => setPrefs({ defaultView: d.value as MapPrefs['defaultView'] })}
        >
          <Radio value="2d" label="2D" />
          <Radio value="3d" label="3D" />
          <Radio value="last" label="The view I used last" />
        </RadioGroup>
      </Field>
      <Field label="2D orientation" hint="The game's map is turned 45° from the world's axes.">
        <Switch
          checked={!prefs.rawAxes}
          onChange={(_, d) => setPrefs({ rawAxes: !d.checked })}
          label={prefs.rawAxes ? 'Raw world axes (x right, y up)' : 'As in game (turned 45°)'}
        />
      </Field>
      <Field label="3D texture quality" hint="Higher quality reads and decodes more from the install.">
        <RadioGroup
          layout="horizontal"
          value={String(prefs.quality)}
          onChange={(_, d) => setPrefs({ quality: d.value === '1024' ? 1024 : 512 })}
        >
          <Radio value="512" label="Standard (512 px)" />
          <Radio value="1024" label="High (1024 px)" />
        </RadioGroup>
      </Field>
      <Field label="3D draw distance" hint="Models fade into fog towards this distance and aren’t drawn past it. Shorter is faster.">
        <div className={styles.slider}>
          <Slider
            className={styles.sliderInput}
            aria-label="3D draw distance"
            min={150}
            max={2000}
            step={50}
            value={prefs.drawDistance}
            onChange={(_, d) => setPrefs({ drawDistance: d.value })}
          />
          <Caption1>{prefs.drawDistance} m</Caption1>
        </div>
      </Field>
      {selected ? (
        <InstallPicker buildId={selected.id} buildLabel={selected.label} />
      ) : (
        <Body1 className={styles.muted}>Index a build to choose its game install.</Body1>
      )}
    </div>
  );
}
