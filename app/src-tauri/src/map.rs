//! Map and texture commands: installs, worlds, areas, the models, textures and heightfields the map draws, and
//! the texture viewer's mips and atlas frames.
//!
//! Bulk data goes back as raw bytes (`tauri::ipc::Response`, an ArrayBuffer in the page). A batch is
//! `[u32 LE header length][header JSON][body]`; the header is an array of items, each with the `offset` and
//! `length` of its bytes in the body plus its metadata (or the problem that stopped it from loading).
//!
//! The install is only read (CASC, through `codex-core`), and payloads are never decrypted. Choices are kept
//! in the app data folder (`map-settings.json`).

use std::collections::{HashMap, VecDeque};
use std::hash::Hash;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use codex_core::areacache::{self, AreaCache};
use codex_core::assets::{Assets, LoadedModel, LoadedTexture, Problem, SharedPayloads};
use codex_core::casc::Casc;
use codex_core::dungeon::{self, Coverage, DungeonView, LinkIndex, LinkRules};
use codex_core::install::{self, BuildInstall, InstallInfo};
use codex_core::map::{self, Area, AreaSpec};
use codex_core::mapfind;
use codex_core::mesh::Heightfield;
use codex_core::placement::{self, PlacementCache};
use codex_core::source::Source;
use codex_core::texcapture;
use codex_core::texview::{self, TextureInfo, TextureList};
use codex_core::{paths, registry};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, State};

use super::{CmdResult, anyhow_err, blocking, builds_dir, checked_id, err, open_build};

/// Most items in one batch request.
const MAX_BATCH: usize = 256;
/// Largest texture side the viewers ask for.
const MAX_TEXTURE: u32 = 2048;

/// A small least-recently-used cache bounded by total bytes.
struct ByteLru<K, V> {
    map: HashMap<K, (Arc<V>, usize)>,
    order: VecDeque<K>,
    bytes: usize,
    cap: usize,
}

impl<K: Eq + Hash + Clone, V> ByteLru<K, V> {
    fn new(cap: usize) -> Self {
        ByteLru {
            map: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            cap,
        }
    }

    fn get(&mut self, k: &K) -> Option<Arc<V>> {
        let v = self.map.get(k)?.0.clone();
        if let Some(i) = self.order.iter().position(|x| x == k) {
            let k = self.order.remove(i).expect("position is in range");
            self.order.push_back(k);
        }
        Some(v)
    }

    fn put(&mut self, k: K, v: Arc<V>, size: usize) {
        if let Some((_, old)) = self.map.insert(k.clone(), (v, size)) {
            self.bytes -= old;
            self.order.retain(|x| x != &k);
        }
        self.bytes += size;
        self.order.push_back(k);
        while self.bytes > self.cap && self.order.len() > 1 {
            if let Some(old) = self.order.pop_front()
                && let Some((_, s)) = self.map.remove(&old)
            {
                self.bytes -= s;
            }
        }
    }

    fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
        self.bytes = 0;
    }

    /// Keeps only the entries whose key passes `keep`.
    fn retain(&mut self, keep: impl Fn(&K) -> bool) {
        let mut freed = 0;
        self.map.retain(|k, (_, size)| {
            let ok = keep(k);
            if !ok {
                freed += *size;
            }
            ok
        });
        self.bytes -= freed;
        self.order.retain(|k| keep(k));
    }
}

type ModelKey = (String, i64);
/// (build, sno, largest side) — or `LEVEL | level` for one exact mip.
type TextureKey = (String, i64, u32);
const LEVEL: u32 = 1 << 31;

/// Map state shared by the commands.
pub struct MapState {
    /// The install each build uses (resolved once; cleared when the user changes it). "None found" is looked for
    /// again after [`NO_INSTALL_RECHECK`], so a game installed while the app runs is picked up.
    installs: Mutex<HashMap<String, (Instant, Option<BuildInstall>)>>,
    /// Open installs by folder (their TVFS tables take a few seconds to read).
    cascs: Mutex<HashMap<PathBuf, Arc<Casc>>>,
    /// Each build's shared-payload table, with the index time it was read at (a re-index reads it again).
    shared: Mutex<HashMap<String, (i64, Arc<SharedPayloads>)>>,
    /// The last areas built: (build id, spec, area).
    areas: Mutex<VecDeque<(String, AreaSpec, Arc<Area>)>>,
    models: Mutex<ByteLru<ModelKey, LoadedModel>>,
    textures: Mutex<ByteLru<TextureKey, LoadedTexture>>,
    /// Atlas frames by (build, handle, side).
    icons: Mutex<ByteLru<TextureKey, LoadedTexture>>,
    heightfields: Mutex<ByteLru<ModelKey, HeightfieldItem>>,
    /// Generated-world links per build, with the stamp (index time + rules file) they were read at.
    links: Mutex<HashMap<String, (String, Arc<LinkIndex>)>>,
    coverage: Mutex<HashMap<String, (String, Arc<Coverage>)>>,
}

impl Default for MapState {
    fn default() -> Self {
        MapState {
            installs: Mutex::default(),
            cascs: Mutex::default(),
            shared: Mutex::default(),
            areas: Mutex::default(),
            models: Mutex::new(ByteLru::new(384 << 20)),
            textures: Mutex::new(ByteLru::new(384 << 20)),
            icons: Mutex::new(ByteLru::new(32 << 20)),
            heightfields: Mutex::new(ByteLru::new(32 << 20)),
            links: Mutex::default(),
            coverage: Mutex::default(),
        }
    }
}

/// How long "this build has no install" is trusted before looking again.
const NO_INSTALL_RECHECK: Duration = Duration::from_secs(30);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl MapState {
    fn install(&self, build_id: &str) -> CmdResult<Option<BuildInstall>> {
        if let Some((at, i)) = lock(&self.installs).get(build_id)
            && (i.is_some() || at.elapsed() < NO_INSTALL_RECHECK)
        {
            return Ok(i.clone());
        }
        let info = registry::info(&builds_dir()?, build_id).map_err(anyhow_err)?;
        let home = paths::app_data_dir();
        let found = install::install_for_build(home.as_deref(), build_id, info.version.as_deref());
        lock(&self.installs).insert(build_id.to_string(), (Instant::now(), found.clone()));
        Ok(found)
    }

    /// The open install for a build, or None when it has no usable one.
    fn casc(&self, build_id: &str) -> CmdResult<Option<Arc<Casc>>> {
        let Some(chosen) = self.install(build_id)?.filter(|i| i.install.usable()) else {
            return Ok(None);
        };
        let path = PathBuf::from(&chosen.install.path);
        let mut cascs = lock(&self.cascs);
        if let Some(c) = cascs.get(&path) {
            if c.is_current() {
                return Ok(Some(c.clone()));
            }
            log::info!(target: "map", "the install at {} was patched; reading it again", path.display());
            cascs.remove(&path);
            drop(cascs);
            // the decoded models and textures came from the old files
            self.clear_assets();
            cascs = lock(&self.cascs);
        }
        log::info!(target: "map", "opening the install at {}", path.display());
        let casc =
            Arc::new(Casc::open(&path).map_err(|e| format!("Couldn't read the install: {e}"))?);
        log::info!(
            target: "map",
            "install ready: version {}, {} payloads ({} ms)",
            casc.info.version,
            casc.stats.payloads,
            casc.stats.open_ms
        );
        cascs.insert(path, casc.clone());
        Ok(Some(casc))
    }

    fn shared(&self, build_id: &str, indexed_at: i64, root: &Source) -> Arc<SharedPayloads> {
        let mut shared = lock(&self.shared);
        if let Some((at, s)) = shared.get(build_id)
            && *at == indexed_at
        {
            return s.clone();
        }
        let s = Arc::new(SharedPayloads::load(root));
        shared.insert(build_id.to_string(), (indexed_at, s.clone()));
        s
    }

    fn cached_area(&self, build_id: &str, spec: &AreaSpec) -> Option<Arc<Area>> {
        lock(&self.areas)
            .iter()
            .find(|(b, s, _)| b == build_id && s == spec)
            .map(|(_, _, a)| a.clone())
    }

    fn keep_area(&self, build_id: &str, area: Arc<Area>) {
        let mut areas = lock(&self.areas);
        areas.retain(|(b, s, _)| !(b == build_id && *s == area.spec));
        areas.push_back((build_id.to_string(), area.spec.clone(), area));
        while areas.len() > 2 {
            areas.pop_front();
        }
    }

    /// Forgets everything tied to a build's install (after the user picks another one).
    fn forget_install(&self, build_id: &str) {
        lock(&self.installs).remove(build_id);
        lock(&self.areas).retain(|(b, _, _)| b != build_id);
        self.clear_assets();
    }

    /// Drops the decoded models, textures and heightfields (they come from an install's files).
    fn clear_assets(&self) {
        lock(&self.areas).clear();
        lock(&self.models).clear();
        lock(&self.textures).clear();
        lock(&self.icons).clear();
        lock(&self.heightfields).clear();
    }

    /// Forgets everything kept for a build (it was removed).
    pub fn forget_build(&self, build_id: &str) {
        lock(&self.installs).remove(build_id);
        lock(&self.shared).remove(build_id);
        lock(&self.areas).retain(|(b, _, _)| b != build_id);
        lock(&self.links).remove(build_id);
        lock(&self.coverage).remove(build_id);
        lock(&self.models).retain(|k| k.0 != build_id);
        lock(&self.textures).retain(|k| k.0 != build_id);
        lock(&self.icons).retain(|k| k.0 != build_id);
        lock(&self.heightfields).retain(|k| k.0 != build_id);
    }
}

/// What the build's index, export folder and install give a map request.
struct Ctx {
    conn: codex_core::rusqlite::Connection,
    root: Source,
    casc: Option<Arc<Casc>>,
    shared: Arc<SharedPayloads>,
}

fn ctx(state: &MapState, build_id: &str, with_install: bool) -> CmdResult<Ctx> {
    let (conn, root) = open_build(checked_id(build_id)?)?;
    let casc = if with_install {
        state.casc(build_id)?
    } else {
        None
    };
    let indexed_at: i64 = conn
        .query_row("SELECT value FROM meta WHERE key = 'indexed_at'", [], |r| {
            r.get::<_, String>(0)
        })
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let shared = state.shared(build_id, indexed_at, &root);
    Ok(Ctx {
        conn,
        root,
        casc,
        shared,
    })
}

/// `[u32 header length][header JSON][body]`. The header is padded with spaces to a multiple of 4 bytes, so the
/// body (and every item in it, all made of 4-byte values) can be viewed as floats in the page without a copy.
fn batch_bytes<T: Serialize>(items: &[T], body: Vec<u8>) -> CmdResult<Vec<u8>> {
    let mut header = serde_json::to_vec(items).map_err(err)?;
    while !header.len().is_multiple_of(4) {
        header.push(b' ');
    }
    let mut out = Vec::with_capacity(4 + header.len() + body.len());
    out.extend_from_slice(&(header.len() as u32).to_le_bytes());
    out.extend_from_slice(&header);
    out.extend_from_slice(&body);
    Ok(out)
}

fn batch<T: Serialize>(items: &[T], body: Vec<u8>) -> CmdResult<Response> {
    Ok(Response::new(batch_bytes(items, body)?))
}

/// An area without its instance buffer, shared with the cache instead of copied.
pub struct AreaJson(Arc<Area>);

impl Serialize for AreaJson {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(s)
    }
}

// ---- installs ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapInstalls {
    build_version: Option<String>,
    /// The install the map uses for this build, if any.
    current: Option<BuildInstall>,
    /// Installs found in the usual folders.
    detected: Vec<InstallInfo>,
}

fn installs_of(state: &MapState, build_id: &str) -> CmdResult<MapInstalls> {
    let info = registry::info(&builds_dir()?, build_id).map_err(anyhow_err)?;
    Ok(MapInstalls {
        build_version: info.version,
        current: state.install(build_id)?,
        detected: install::detect(),
    })
}

#[tauri::command]
pub async fn map_installs(
    state: State<'_, Arc<MapState>>,
    build_id: String,
) -> CmdResult<MapInstalls> {
    let state = state.inner().clone();
    blocking(move || installs_of(&state, checked_id(&build_id)?)).await
}

/// Remembers the install folder for a build (`None` goes back to automatic detection). Only the choice is
/// written, to the app data folder; the install itself is never touched.
#[tauri::command]
pub async fn map_set_install(
    state: State<'_, Arc<MapState>>,
    build_id: String,
    path: Option<String>,
) -> CmdResult<MapInstalls> {
    let state = state.inner().clone();
    blocking(move || {
        let id = checked_id(&build_id)?;
        let home = paths::app_data_dir().ok_or_else(|| {
            "Can't find the app data folder (LOCALAPPDATA is not set).".to_owned()
        })?;
        install::set_install(&home, id, path.as_deref().map(Path::new)).map_err(anyhow_err)?;
        state.forget_install(id);
        installs_of(&state, id)
    })
    .await
}

// ---- worlds and areas -------------------------------------------------------------------------------------

#[tauri::command]
pub async fn map_worlds(build_id: String) -> CmdResult<Vec<map::WorldInfo>> {
    blocking(move || {
        let (conn, _) = open_build(checked_id(&build_id)?)?;
        map::worlds(&conn).map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
pub async fn map_world_overview(
    state: State<'_, Arc<MapState>>,
    places: State<'_, Arc<PlacementCache>>,
    build_id: String,
    world: i64,
) -> CmdResult<map::WorldOverview> {
    let (state, places) = (state.inner().clone(), places.inner().clone());
    blocking(move || {
        let c = ctx(&state, &build_id, false)?;
        let globals =
            placement::global_markers_of(&c.conn, &c.root, &places).map_err(anyhow_err)?;
        let assets = Assets::new(&c.conn, &c.root, None, &c.shared);
        map::world_overview(
            &assets,
            &c.conn,
            world,
            globals.as_deref().map(Vec::as_slice),
        )
        .map_err(anyhow_err)
    })
    .await
}

/// Worlds, zones, level areas and scenes whose name, display name or SNO matches `query`, best first.
#[tauri::command]
pub async fn map_find_places(
    build_id: String,
    query: String,
    limit: Option<usize>,
) -> CmdResult<Vec<mapfind::PlaceHit>> {
    blocking(move || {
        let (conn, _) = open_build(checked_id(&build_id)?)?;
        mapfind::find_places(&conn, &query, limit.unwrap_or(30).min(200)).map_err(anyhow_err)
    })
    .await
}

/// Where a world, zone, level area or scene lies: its tiles and global markers, per world.
#[tauri::command]
pub async fn map_locate_place(
    state: State<'_, Arc<MapState>>,
    places: State<'_, Arc<PlacementCache>>,
    build_id: String,
    sno: i64,
) -> CmdResult<mapfind::PlaceLocation> {
    let (state, places) = (state.inner().clone(), places.inner().clone());
    blocking(move || {
        let c = ctx(&state, &build_id, false)?;
        let globals =
            placement::global_markers_of(&c.conn, &c.root, &places).map_err(anyhow_err)?;
        let assets = Assets::new(&c.conn, &c.root, None, &c.shared);
        mapfind::locate_place(&assets, &c.conn, globals.as_deref().map(Vec::as_slice), sno)
            .map_err(anyhow_err)
    })
    .await
}

// ---- generated worlds ---------------------------------------------------------------------------------------

/// When a build's links were read: its index time and the rules file's (`<home>/map-links.toml`).
fn link_stamp(build_id: &str) -> CmdResult<String> {
    let info = registry::info(&builds_dir()?, checked_id(build_id)?).map_err(anyhow_err)?;
    let rules = paths::app_data_dir()
        .and_then(|h| std::fs::metadata(h.join(dungeon::RULES_FILE)).ok())
        .and_then(|m| m.modified().ok())
        .map(|t| format!("{t:?}"))
        .unwrap_or_default();
    Ok(format!("{}|{rules}", info.indexed_at.unwrap_or(0)))
}

fn links_for(state: &MapState, build_id: &str, c: &Ctx) -> CmdResult<Arc<LinkIndex>> {
    let stamp = link_stamp(build_id)?;
    if let Some((s, l)) = lock(&state.links).get(build_id)
        && *s == stamp
    {
        return Ok(l.clone());
    }
    let rules = LinkRules::load(paths::app_data_dir().as_deref()).map_err(anyhow_err)?;
    let links = Arc::new(LinkIndex::build(&c.conn, rules).map_err(anyhow_err)?);
    lock(&state.links).insert(build_id.to_string(), (stamp, links.clone()));
    Ok(links)
}

/// A world's interior tiles, own marker sets and entrances (for worlds the server builds from tiles).
#[tauri::command]
pub async fn map_dungeon(
    state: State<'_, Arc<MapState>>,
    places: State<'_, Arc<PlacementCache>>,
    build_id: String,
    world: i64,
) -> CmdResult<DungeonView> {
    let (state, places) = (state.inner().clone(), places.inner().clone());
    blocking(move || {
        let c = ctx(&state, &build_id, false)?;
        let links = links_for(&state, &build_id, &c)?;
        let globals =
            placement::global_markers_of(&c.conn, &c.root, &places).map_err(anyhow_err)?;
        links
            .dungeon(
                &c.conn,
                &c.root,
                globals.as_deref().map(Vec::as_slice),
                world,
                true,
            )
            .map_err(anyhow_err)
    })
    .await
}

/// The cached coverage report, serialized without a copy.
pub struct CoverageJson(Arc<Coverage>);

impl Serialize for CoverageJson {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(s)
    }
}

/// Which worlds the map can draw, link or only list, and the tile layers nothing reaches.
#[tauri::command]
pub async fn map_coverage(
    state: State<'_, Arc<MapState>>,
    places: State<'_, Arc<PlacementCache>>,
    build_id: String,
) -> CmdResult<CoverageJson> {
    let (state, places) = (state.inner().clone(), places.inner().clone());
    blocking(move || {
        let stamp = link_stamp(&build_id)?;
        if let Some((s, cov)) = lock(&state.coverage).get(&build_id)
            && *s == stamp
        {
            return Ok(CoverageJson(cov.clone()));
        }
        let c = ctx(&state, &build_id, false)?;
        let links = links_for(&state, &build_id, &c)?;
        let globals =
            placement::global_markers_of(&c.conn, &c.root, &places).map_err(anyhow_err)?;
        log::info!(target: "map", "checking which worlds the map covers");
        let cov = Arc::new(
            links
                .coverage(&c.conn, &c.root, globals.as_deref().map(Vec::as_slice))
                .map_err(anyhow_err)?,
        );
        lock(&state.coverage).insert(build_id, (stamp, cov.clone()));
        Ok(CoverageJson(cov))
    })
    .await
}

pub const AREA_EVENT: &str = "map-area";

/// Progress of an area being built (or read from the disk cache).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AreaEvent {
    pub build_id: String,
    pub spec: AreaSpec,
    /// tiles, zone sets, scenery chunks, ground colours, or cached.
    pub stage: String,
    pub done: usize,
    pub total: usize,
}

/// What an area was built from: the index, the install (or none) and the payloads it could open.
fn area_stamp(build_id: &str, c: &Ctx) -> CmdResult<String> {
    let info = registry::info(&builds_dir()?, checked_id(build_id)?).map_err(anyhow_err)?;
    let install = c
        .casc
        .as_ref()
        .map(|k| {
            format!(
                "{}|{}|{}",
                k.install.display(),
                k.info.version,
                k.info.build_key
            )
        })
        .unwrap_or_else(|| "no install".into());
    Ok(format!("{}|{install}", info.indexed_at.unwrap_or(0)))
}

fn area_for(
    state: &MapState,
    build_id: &str,
    spec: &AreaSpec,
    report: &dyn Fn(AreaEvent),
) -> CmdResult<Arc<Area>> {
    if let Some(a) = state.cached_area(build_id, spec) {
        return Ok(a);
    }
    let c = ctx(state, build_id, true)?;
    let event = |stage: &str, done: usize, total: usize| AreaEvent {
        build_id: build_id.to_string(),
        spec: spec.clone(),
        stage: stage.to_string(),
        done,
        total,
    };
    // built before for the same index and install: read it back
    let disk = paths::app_data_dir()
        .map(|home| AreaCache::for_build(&home, build_id, areacache::DEFAULT_CAP));
    let key = AreaCache::key(spec, &area_stamp(build_id, &c)?);
    if let Some(area) = disk.as_ref().and_then(|d| d.load(&key)) {
        log::info!(target: "map", "area read from the cache: {}", describe(spec));
        report(event("cached", 1, 1));
        let area = Arc::new(area);
        state.keep_area(build_id, area.clone());
        return Ok(area);
    }
    log::info!(target: "map", "building the area: {}", describe(spec));
    let mut assets = Assets::new(&c.conn, &c.root, c.casc.as_deref(), &c.shared);
    let mut last = Instant::now() - Duration::from_secs(1);
    let mut progress = |stage: &str, done: usize, total: usize| {
        if last.elapsed() >= Duration::from_millis(150) {
            last = Instant::now();
            report(event(stage, done, total));
        }
    };
    let area = Arc::new(
        map::build_area_with(&mut assets, &c.conn, spec, &mut progress).map_err(anyhow_err)?,
    );
    for line in area.problems.summary() {
        log::warn!(target: "map", "area: {line}");
    }
    log::info!(target: "map", "area built in {:.1} s", area.build_ms as f64 / 1000.0);
    if let Some(d) = &disk
        && let Err(e) = d.store(&key, &area)
    {
        log::warn!(target: "map", "couldn't cache the area: {e:#}");
    }
    state.keep_area(build_id, area.clone());
    Ok(area)
}

fn describe(spec: &AreaSpec) -> String {
    match spec {
        AreaSpec::World { x0, y0, nx, ny, .. } => format!("{nx}×{ny} tiles from {x0:.0}, {y0:.0}"),
        AreaSpec::Scene { scene } => format!("scene {scene}"),
    }
}

/// Builds an area (or takes it from the cache) and returns everything but its instance buffer.
#[tauri::command]
pub async fn map_area(
    app: AppHandle,
    state: State<'_, Arc<MapState>>,
    build_id: String,
    spec: AreaSpec,
) -> CmdResult<AreaJson> {
    let state = state.inner().clone();
    blocking(move || {
        let report = |e: AreaEvent| {
            let _ = app.emit(AREA_EVENT, e);
        };
        area_for(&state, &build_id, &spec, &report).map(AreaJson)
    })
    .await
}

/// An area's instance buffer (44 bytes per instance; see `codex_core::map`).
#[tauri::command]
pub async fn map_area_instances(
    state: State<'_, Arc<MapState>>,
    build_id: String,
    spec: AreaSpec,
) -> CmdResult<Response> {
    let state = state.inner().clone();
    blocking(move || {
        let area = area_for(&state, &build_id, &spec, &|_| {})?;
        Ok(Response::new(area.instances.clone()))
    })
    .await
}

// ---- models, textures, heightfields -------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelItem<'a> {
    #[serde(flatten)]
    loaded: &'a LoadedModel,
    offset: usize,
    length: usize,
}

/// Decoded models: per item the parts (offsets into its bytes) and the geometry (positions f32×3, then UVs
/// f32×2, then normals i8×3 padded to 4 bytes, then u32 indices, per part).
#[tauri::command]
pub async fn map_models(
    state: State<'_, Arc<MapState>>,
    build_id: String,
    snos: Vec<i64>,
) -> CmdResult<Response> {
    let state = state.inner().clone();
    blocking(move || {
        let c = ctx(&state, &build_id, true)?;
        let mut assets = Assets::new(&c.conn, &c.root, c.casc.as_deref(), &c.shared);
        let mut loaded = Vec::new();
        for sno in snos.into_iter().take(MAX_BATCH) {
            let key = (build_id.clone(), sno);
            let cached = lock(&state.models).get(&key);
            let m = match cached {
                Some(m) => m,
                None => {
                    let m = Arc::new(assets.model(sno).map_err(anyhow_err)?);
                    let size = m.model.as_ref().map_or(0, |m| m.bytes.len()) + 256;
                    lock(&state.models).put(key, m.clone(), size);
                    m
                }
            };
            loaded.push(m);
        }
        let mut body = Vec::new();
        let items: Vec<ModelItem> = loaded
            .iter()
            .map(|m| {
                let offset = body.len();
                if let Some(model) = &m.model {
                    body.extend_from_slice(&model.bytes);
                }
                ModelItem {
                    loaded: m,
                    offset,
                    length: body.len() - offset,
                }
            })
            .collect();
        batch(&items, body)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TextureItem<'a> {
    #[serde(flatten)]
    loaded: &'a LoadedTexture,
    offset: usize,
    length: usize,
}

/// Decoded textures as RGBA8, each at most `max` pixels on its longest side.
#[tauri::command]
pub async fn map_textures(
    state: State<'_, Arc<MapState>>,
    build_id: String,
    snos: Vec<i64>,
    max: u32,
) -> CmdResult<Response> {
    let state = state.inner().clone();
    let max = max.clamp(16, MAX_TEXTURE);
    blocking(move || {
        let c = ctx(&state, &build_id, true)?;
        let mut assets = Assets::new(&c.conn, &c.root, c.casc.as_deref(), &c.shared);
        let mut loaded = Vec::new();
        for sno in snos.into_iter().take(MAX_BATCH) {
            let key = (build_id.clone(), sno, max);
            let cached = lock(&state.textures).get(&key);
            let t = match cached {
                Some(t) => t,
                None => {
                    let t = Arc::new(assets.texture(sno, max).map_err(anyhow_err)?);
                    let size = t.image.as_ref().map_or(0, |i| i.rgba.len()) + 256;
                    lock(&state.textures).put(key, t.clone(), size);
                    t
                }
            };
            loaded.push(t);
        }
        texture_batch(&loaded)
    })
    .await
}

fn texture_batch(loaded: &[Arc<LoadedTexture>]) -> CmdResult<Response> {
    let mut body = Vec::new();
    let items: Vec<TextureItem> = loaded
        .iter()
        .map(|t| {
            let offset = body.len();
            if let Some(img) = &t.image {
                body.extend_from_slice(&img.rgba);
            }
            TextureItem {
                loaded: t,
                offset,
                length: body.len() - offset,
            }
        })
        .collect();
    batch(&items, body)
}

// ---- texture viewer ---------------------------------------------------------------------------------------

/// Texture files by name (or SNO), a page at a time.
#[tauri::command]
pub async fn texture_list(
    build_id: String,
    query: String,
    atlases: bool,
    offset: i64,
    limit: i64,
) -> CmdResult<TextureList> {
    blocking(move || {
        let (conn, _) = open_build(checked_id(&build_id)?)?;
        texview::list(&conn, &query, atlases, offset.max(0), limit.clamp(1, 500))
            .map_err(anyhow_err)
    })
    .await
}

/// A texture's format, mips and atlas frames, and which payloads the install has.
#[tauri::command]
pub async fn texture_info(
    state: State<'_, Arc<MapState>>,
    build_id: String,
    sno: i64,
) -> CmdResult<Option<TextureInfo>> {
    let state = state.inner().clone();
    blocking(move || {
        let c = ctx(&state, &build_id, true)?;
        let assets = Assets::new(&c.conn, &c.root, c.casc.as_deref(), &c.shared);
        texview::info(&assets, &c.conn, sno).map_err(anyhow_err)
    })
    .await
}

/// One texture as a one-item batch: an exact mip `level` (full size), or the largest mip within `max`.
#[tauri::command]
pub async fn texture_image(
    state: State<'_, Arc<MapState>>,
    build_id: String,
    sno: i64,
    level: Option<usize>,
    max: Option<u32>,
) -> CmdResult<Response> {
    let state = state.inner().clone();
    blocking(move || {
        let c = ctx(&state, &build_id, true)?;
        let mut assets = Assets::new(&c.conn, &c.root, c.casc.as_deref(), &c.shared);
        let req = codex_core::assets::TextureRequest {
            max_side: max.unwrap_or(4096).clamp(16, 8192),
            level,
            codec: None,
        };
        let key = (
            build_id.clone(),
            sno,
            level.map_or(req.max_side, |l| LEVEL | l as u32),
        );
        let cached = lock(&state.textures).get(&key);
        let t = match cached {
            Some(t) => t,
            None => {
                let t = Arc::new(assets.texture_with(sno, &req).map_err(anyhow_err)?);
                if let Some(p) = &t.problem {
                    log::info!(target: "map", "texture {sno}: {}", p.detail);
                }
                let size = t.image.as_ref().map_or(0, |i| i.rgba.len()) + 256;
                lock(&state.textures).put(key, t.clone(), size);
                t
            }
        };
        texture_batch(&[t])
    })
    .await
}

/// Atlas frames named by image handles, each decoded at a mip where it's at least `side` pixels across. A handle
/// no texture has comes back as a "missing" problem.
#[tauri::command]
pub async fn texture_frames(
    state: State<'_, Arc<MapState>>,
    build_id: String,
    handles: Vec<i64>,
    side: u32,
) -> CmdResult<Response> {
    let state = state.inner().clone();
    let side = side.clamp(16, 512);
    blocking(move || {
        let c = ctx(&state, &build_id, true)?;
        let mut assets = Assets::new(&c.conn, &c.root, c.casc.as_deref(), &c.shared);
        let mut loaded = Vec::new();
        for handle in handles.into_iter().take(MAX_BATCH) {
            let key = (build_id.clone(), handle, side);
            if let Some(t) = lock(&state.icons).get(&key) {
                loaded.push(t);
                continue;
            }
            let t = match texview::frame_of_handle(&c.conn, handle).map_err(anyhow_err)? {
                Some(f) => {
                    texview::frame_image(&mut assets, f.texture, f.uv, side).map_err(anyhow_err)?
                }
                None => LoadedTexture {
                    sno: 0,
                    name: String::new(),
                    format: None,
                    image: None,
                    width: 0,
                    height: 0,
                    level: None,
                    avg: None,
                    avg_error: None,
                    problem: Some(Problem {
                        kind: "missing".into(),
                        detail: "no texture of this build has this image handle".into(),
                    }),
                },
            };
            let t = Arc::new(t);
            let size = t.image.as_ref().map_or(0, |i| i.rgba.len()) + 256;
            lock(&state.icons).put(key, t.clone(), size);
            loaded.push(t);
        }
        texture_batch(&loaded)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HeightfieldItem {
    sno: i64,
    #[serde(flatten)]
    field: Option<Heightfield>,
    problem: Option<Problem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HeightfieldEntry<'a> {
    #[serde(flatten)]
    item: &'a HeightfieldItem,
    offset: usize,
    length: usize,
}

/// Tile heightfields of scene appearances: `n` × `n` f32 heights (world z) `cell` metres apart, `[ix * n + iy]`.
#[tauri::command]
pub async fn map_heightfields(
    state: State<'_, Arc<MapState>>,
    build_id: String,
    snos: Vec<i64>,
) -> CmdResult<Response> {
    let state = state.inner().clone();
    blocking(move || {
        let c = ctx(&state, &build_id, true)?;
        let assets = Assets::new(&c.conn, &c.root, c.casc.as_deref(), &c.shared);
        let mut loaded = Vec::new();
        for sno in snos.into_iter().take(MAX_BATCH) {
            let key = (build_id.clone(), sno);
            let cached = lock(&state.heightfields).get(&key);
            let h = match cached {
                Some(h) => h,
                None => {
                    let (field, problem) = match assets.heightfield(sno).map_err(anyhow_err)? {
                        Ok(f) => (f, None),
                        Err(p) => (None, Some(p)),
                    };
                    let size = field.as_ref().map_or(0, |f| f.heights.len() * 4) + 64;
                    let h = Arc::new(HeightfieldItem {
                        sno,
                        field,
                        problem,
                    });
                    lock(&state.heightfields).put(key, h.clone(), size);
                    h
                }
            };
            loaded.push(h);
        }
        let mut body = Vec::new();
        let items: Vec<HeightfieldEntry> = loaded
            .iter()
            .map(|h| {
                let offset = body.len();
                if let Some(f) = &h.field {
                    for v in &f.heights {
                        body.extend_from_slice(&v.to_le_bytes());
                    }
                }
                HeightfieldEntry {
                    item: h,
                    offset,
                    length: body.len() - offset,
                }
            })
            .collect();
        batch(&items, body)
    })
    .await
}

// ---- texture captures ----

const CAPTURE_EVENT: &str = "texture-capture";
/// The running capture's stop flag (one at a time).
static CAPTURE_RUN: Mutex<Option<Arc<std::sync::atomic::AtomicBool>>> = Mutex::new(None);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CaptureEvent {
    build_id: String,
    stage: String,
    done: usize,
    total: usize,
}

fn home() -> CmdResult<PathBuf> {
    paths::app_data_dir().ok_or_else(|| "Can't find the app data folder.".to_owned())
}

#[tauri::command]
pub async fn texcap_list() -> CmdResult<Vec<texcapture::CaptureInfo>> {
    blocking(move || texcapture::list(&home()?).map_err(anyhow_err)).await
}

/// Takes a capture of the install set for this build (Settings → Map), naming textures from the build's index.
#[tauri::command]
pub async fn texcap_take(
    app: AppHandle,
    state: State<'_, Arc<MapState>>,
    build_id: String,
    label: Option<String>,
) -> CmdResult<texcapture::CaptureInfo> {
    let state = state.inner().clone();
    blocking(move || {
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        {
            let mut run = lock(&CAPTURE_RUN);
            if run.is_some() {
                return Err("A texture capture is already running.".into());
            }
            *run = Some(cancel.clone());
        }
        struct Clear;
        impl Drop for Clear {
            fn drop(&mut self) {
                *lock(&CAPTURE_RUN) = None;
            }
        }
        let _clear = Clear;
        let c = ctx(&state, &build_id, true)?;
        let casc = c
            .casc
            .clone()
            .ok_or("This build has no Diablo IV install set (Settings → Map).")?;
        let build_label = registry::list(&builds_dir()?)
            .into_iter()
            .find(|b| b.id == build_id)
            .map(|b| b.label)
            .unwrap_or_else(|| build_id.clone());
        let home = home()?;
        let watch = texcapture::load_watch(&home);
        let label = label
            .filter(|l| !l.trim().is_empty())
            .unwrap_or_else(|| build_label.clone());
        let last = Mutex::new(Instant::now() - Duration::from_secs(1));
        let progress = |stage: &str, done: usize, total: usize| {
            let mut t = lock(&last);
            if t.elapsed() >= Duration::from_millis(150) || done == total {
                *t = Instant::now();
                let _ = app.emit(
                    CAPTURE_EVENT,
                    CaptureEvent {
                        build_id: build_id.clone(),
                        stage: stage.to_string(),
                        done,
                        total,
                    },
                );
            }
        };
        texcapture::capture(
            &texcapture::CaptureRequest {
                home: &home,
                label: &label,
                build_id: &build_id,
                build_label: &build_label,
                conn: &c.conn,
                src: &c.root,
                casc: &casc,
                watch: &watch,
            },
            &cancel,
            &progress,
        )
        .map_err(anyhow_err)
    })
    .await
}

#[tauri::command]
pub fn texcap_cancel() {
    if let Some(c) = lock(&CAPTURE_RUN).as_ref() {
        c.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

#[tauri::command]
pub async fn texcap_remove(id: String) -> CmdResult<()> {
    blocking(move || texcapture::remove(&home()?, &id).map_err(anyhow_err)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn texcap_compare(
    a: String,
    b: String,
    status: Option<String>,
    name: Option<String>,
    kept_only: Option<bool>,
    offset: Option<i64>,
    limit: Option<i64>,
) -> CmdResult<texcapture::CaptureDiff> {
    blocking(move || {
        texcapture::compare(
            &home()?,
            &a,
            &b,
            &texcapture::DiffFilter {
                status: status.as_deref(),
                name: name.as_deref(),
                kept_only: kept_only.unwrap_or(false),
            },
            offset.unwrap_or(0),
            limit.unwrap_or(200),
        )
        .map_err(anyhow_err)
    })
    .await
}

/// A capture's kept copy of a texture, as a one-item texture batch (a "missing" problem when it has none).
#[tauri::command]
pub async fn texcap_image(id: String, sno: i64) -> CmdResult<Response> {
    blocking(move || {
        let img = texcapture::kept_image(&home()?, &id, sno).map_err(anyhow_err)?;
        let t = LoadedTexture {
            sno,
            name: String::new(),
            format: None,
            width: img.as_ref().map_or(0, |i| i.width),
            height: img.as_ref().map_or(0, |i| i.height),
            level: None,
            avg: None,
            avg_error: None,
            problem: img.is_none().then(|| Problem {
                kind: "missing".into(),
                detail: "this capture kept no copy of it".into(),
            }),
            image: img,
        };
        texture_batch(&[Arc::new(t)])
    })
    .await
}

#[tauri::command]
pub async fn texcap_regions(
    a: String,
    b: String,
    sno: i64,
) -> CmdResult<Option<texcapture::Regions>> {
    blocking(move || texcapture::regions(&home()?, &a, &b, sno).map_err(anyhow_err)).await
}

#[tauri::command]
pub async fn texcap_watch() -> CmdResult<texcapture::WatchSettings> {
    blocking(move || Ok(texcapture::load_watch(&home()?))).await
}

#[tauri::command]
pub async fn texcap_set_watch(
    watch: texcapture::WatchSettings,
) -> CmdResult<texcapture::WatchSettings> {
    blocking(move || {
        let home = home()?;
        texcapture::save_watch(&home, &watch).map_err(anyhow_err)?;
        Ok(texcapture::load_watch(&home))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model_stub() -> LoadedModel {
        LoadedModel {
            sno: 1,
            name: "__synthetic__".into(),
            payload_sno: 1,
            model: None,
            problem: None,
        }
    }

    #[test]
    fn caches_follow_a_reindex_and_forget_a_removed_build() {
        let state = MapState::default();
        // a folder that isn't there: the table reads as empty, which is all this needs
        let root = Source::folder(std::env::temp_dir().join("hc-__synthetic__-no-export"));
        let first = state.shared("a", 1, &root);
        assert!(Arc::ptr_eq(&first, &state.shared("a", 1, &root)));
        // indexed again: read again
        assert!(!Arc::ptr_eq(&first, &state.shared("a", 2, &root)));

        state.shared("b", 1, &root);
        for build in ["a", "b"] {
            lock(&state.models).put((build.into(), 1), Arc::new(model_stub()), 10);
        }
        state.forget_build("a");
        assert!(lock(&state.shared).get("a").is_none() && lock(&state.shared).get("b").is_some());
        let mut models = lock(&state.models);
        assert!(models.get(&("a".into(), 1)).is_none() && models.get(&("b".into(), 1)).is_some());
        assert_eq!(models.bytes, 10);
    }

    #[test]
    fn lru_drops_the_oldest_past_its_cap() {
        let mut lru: ByteLru<i32, i32> = ByteLru::new(10);
        lru.put(1, Arc::new(1), 4);
        lru.put(2, Arc::new(2), 4);
        assert!(lru.get(&1).is_some()); // 1 is now the most recent
        lru.put(3, Arc::new(3), 4);
        assert!(lru.get(&2).is_none());
        assert!(lru.get(&1).is_some() && lru.get(&3).is_some());
        assert_eq!(lru.bytes, 8);
        // replacing a key updates its size
        lru.put(3, Arc::new(30), 2);
        assert_eq!(lru.bytes, 6);
        assert_eq!(*lru.get(&3).unwrap(), 30);
    }

    #[test]
    fn batches_have_a_header_then_the_bytes() {
        #[derive(Serialize)]
        struct Item {
            offset: usize,
            length: usize,
        }
        let bytes = batch_bytes(
            &[Item {
                offset: 0,
                length: 3,
            }],
            vec![7, 8, 9],
        )
        .unwrap();
        let n = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
        assert_eq!(n % 4, 0);
        let header: serde_json::Value = serde_json::from_slice(&bytes[4..4 + n]).unwrap();
        assert_eq!(header[0]["length"], 3);
        assert_eq!(&bytes[4 + n..], &[7, 8, 9]);
    }
}
