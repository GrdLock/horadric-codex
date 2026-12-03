//! Map commands: installs, worlds, areas, and the models, textures and heightfields the viewers draw.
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

use codex_core::assets::{Assets, LoadedModel, LoadedTexture, Problem, SharedPayloads};
use codex_core::casc::Casc;
use codex_core::install::{self, BuildInstall, InstallInfo};
use codex_core::map::{self, Area, AreaSpec};
use codex_core::mesh::Heightfield;
use codex_core::placement::{self, PlacementCache};
use codex_core::source::Source;
use codex_core::{paths, registry};
use serde::Serialize;
use tauri::State;
use tauri::ipc::Response;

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
}

type ModelKey = (String, i64);
type TextureKey = (String, i64, u32);

/// Map state shared by the commands.
pub struct MapState {
    /// The install each build uses (resolved once; cleared when the user changes it).
    installs: Mutex<HashMap<String, Option<BuildInstall>>>,
    /// Open installs by folder (their TVFS tables take a few seconds to read).
    cascs: Mutex<HashMap<PathBuf, Arc<Casc>>>,
    shared: Mutex<HashMap<String, Arc<SharedPayloads>>>,
    /// The last areas built: (build id, spec, area).
    areas: Mutex<VecDeque<(String, AreaSpec, Arc<Area>)>>,
    models: Mutex<ByteLru<ModelKey, LoadedModel>>,
    textures: Mutex<ByteLru<TextureKey, LoadedTexture>>,
    heightfields: Mutex<ByteLru<ModelKey, HeightfieldItem>>,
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
            heightfields: Mutex::new(ByteLru::new(32 << 20)),
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl MapState {
    fn install(&self, build_id: &str) -> CmdResult<Option<BuildInstall>> {
        if let Some(i) = lock(&self.installs).get(build_id) {
            return Ok(i.clone());
        }
        let info = registry::info(&builds_dir()?, build_id).map_err(anyhow_err)?;
        let home = paths::app_data_dir();
        let found = install::install_for_build(home.as_deref(), build_id, info.version.as_deref());
        lock(&self.installs).insert(build_id.to_string(), found.clone());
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

    fn shared(&self, build_id: &str, root: &Source) -> Arc<SharedPayloads> {
        lock(&self.shared)
            .entry(build_id.to_string())
            .or_insert_with(|| Arc::new(SharedPayloads::load(root)))
            .clone()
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
        lock(&self.models).clear();
        lock(&self.textures).clear();
        lock(&self.heightfields).clear();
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
    let shared = state.shared(build_id, &root);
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

fn area_for(state: &MapState, build_id: &str, spec: &AreaSpec) -> CmdResult<Arc<Area>> {
    if let Some(a) = state.cached_area(build_id, spec) {
        return Ok(a);
    }
    let c = ctx(state, build_id, true)?;
    log::info!(target: "map", "building the area: {}", describe(spec));
    let mut assets = Assets::new(&c.conn, &c.root, c.casc.as_deref(), &c.shared);
    let area = Arc::new(map::build_area(&mut assets, &c.conn, spec).map_err(anyhow_err)?);
    for line in area.problems.summary() {
        log::warn!(target: "map", "area: {line}");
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
    state: State<'_, Arc<MapState>>,
    build_id: String,
    spec: AreaSpec,
) -> CmdResult<AreaJson> {
    let state = state.inner().clone();
    blocking(move || area_for(&state, &build_id, &spec).map(AreaJson)).await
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
        let area = area_for(&state, &build_id, &spec)?;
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

#[cfg(test)]
mod tests {
    use super::*;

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
