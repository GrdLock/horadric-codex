//! Appearance geometry for the map: an Appearance file's JSON describes its vertex and index buffers, the
//! bytes come from its payload (`base:payload\<SNO>`, or the SNO named by `__payloadOverride__`).
//!
//! [`decode`] keeps LOD 0 and the lowest non-empty LOD of each chunk, one part per sub-object segment, as
//! float positions and UVs, byte normals and u32 indices. [`color_texture`] picks a material's base colour map, and
//! [`heightfield`] reads a scene appearance's collision heightfield (the ground of a map tile).

use serde::Deserialize;

/// The parts of an Appearance file the map uses.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct AppearanceDoc {
    #[serde(rename = "__fileName__", default)]
    pub file_name: String,
    #[serde(rename = "__payloadOverride__", default)]
    pub payload_override: Option<String>,
    #[serde(rename = "tStructure", default)]
    pub structure: Structure,
    #[serde(rename = "ptAppearanceMaterials", default)]
    pub materials: Vec<AppearanceMaterial>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Structure {
    #[serde(rename = "ptChunks", default)]
    pub chunks: Vec<Chunk>,
    #[serde(rename = "ptSceneData", default)]
    pub scene_data: Vec<SceneData>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SceneData {
    #[serde(rename = "ptCollisionHeightFields", default)]
    pub heightfields: Option<External>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Chunk {
    #[serde(rename = "aabbBounds", default)]
    pub aabb: Option<Aabb>,
    #[serde(rename = "ptLODs", default)]
    pub lods: Vec<GeoSet>,
    #[serde(rename = "ptChunkVertexBuffers", default)]
    pub vertex_buffers: Vec<VertexBuffer>,
    #[serde(rename = "ptChunkIndexBuffers", default)]
    pub index_buffers: Vec<IndexBuffer>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct Vec3 {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub z: f64,
}

impl Vec3 {
    fn len(self) -> f64 {
        (self.x * self.x + self.y * self.y + self.z * self.z).sqrt()
    }
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct Aabb {
    #[serde(default)]
    pub wp: Vec3,
    #[serde(rename = "wvExt", default)]
    pub ext: Vec3,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct GeoSet {
    #[serde(rename = "ptSubObjects", default)]
    pub sub_objects: Vec<SubObject>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SubObject {
    #[serde(rename = "nVertBufferIndex", default)]
    pub vertex_buffer: i64,
    #[serde(rename = "nIndexBufferIndex", default)]
    pub index_buffer: i64,
    #[serde(rename = "nMaterialIndex", default)]
    pub material: i64,
    #[serde(rename = "ptSegments", default)]
    pub segments: Vec<Segment>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct Segment {
    /// In bytes (divide by the vertex stride).
    #[serde(rename = "nVertOffset", default)]
    pub vert_offset: i64,
    #[serde(rename = "nVertCount", default)]
    pub vert_count: i64,
    /// In indices.
    #[serde(rename = "nIndexOffset", default)]
    pub index_offset: i64,
    #[serde(rename = "nIndexCount", default)]
    pub index_count: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct VertexBuffer {
    #[serde(rename = "dwVertStride", default)]
    pub stride: u32,
    #[serde(rename = "ptVertexElems", default)]
    pub elements: Vec<VertexElem>,
    #[serde(rename = "ptChunkVertices", default)]
    pub vertices: Option<External>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct VertexElem {
    #[serde(rename = "eSemantic", default)]
    pub semantic: i64,
    #[serde(rename = "eFormat", default)]
    pub format: i64,
    #[serde(rename = "nOffset", default)]
    pub offset: u32,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct IndexBuffer {
    #[serde(rename = "pdwChunkIndices", default)]
    pub indices: Option<External>,
}

/// A `DT_VARIABLEARRAY` stored in the payload.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct External {
    #[serde(default)]
    pub value: ExternalValue,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ExternalValue {
    #[serde(rename = "__type__", default)]
    pub ty: String,
    #[serde(rename = "dataOffset", default)]
    pub offset: u64,
    #[serde(rename = "dataSize", default)]
    pub size: u64,
}

impl ExternalValue {
    fn range(&self, len: usize) -> Option<std::ops::Range<usize>> {
        let start = usize::try_from(self.offset).ok()?;
        let end = start.checked_add(usize::try_from(self.size).ok()?)?;
        (self.size > 0 && end <= len).then_some(start..end)
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct AppearanceMaterial {
    #[serde(rename = "ptSOAs", default)]
    pub looks: Vec<SubObjectAppearance>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SubObjectAppearance {
    #[serde(rename = "snoMaterial", default)]
    pub material: Option<SnoRef>,
}

/// A `DT_SNO` reference.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct SnoRef {
    #[serde(rename = "__raw__", default)]
    pub sno: i64,
    #[serde(default)]
    pub name: String,
    #[serde(rename = "__targetFileName__", default)]
    pub target: Option<String>,
}

// ---- materials ------------------------------------------------------------------------------------------

/// The parts of a Material file the map uses.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct MaterialDoc {
    #[serde(rename = "tUberMaterial", default)]
    pub uber: Option<UberMaterial>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UberMaterial {
    #[serde(rename = "ptMatTexList", default)]
    pub textures: Vec<MatTexEntry>,
    #[serde(rename = "snoShaderMap", default)]
    pub shader_map: Option<SnoRef>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MatTexEntry {
    #[serde(rename = "eShaderTex", default)]
    pub slot: i64,
    #[serde(rename = "tMatTex", default)]
    pub tex: Option<MatTex>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MatTex {
    #[serde(rename = "snoTex", default)]
    pub texture: Option<SnoRef>,
    #[serde(rename = "ptTexAnim", default)]
    pub anim: Vec<TexAnim>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct TexAnim {
    #[serde(rename = "flUScale", default)]
    pub u: f32,
    #[serde(rename = "flVScale", default)]
    pub v: f32,
}

/// Last name parts that mark a texture as something other than a colour map.
const NOT_COLOR: &[&str] = &[
    "normal",
    "nrm",
    "norm",
    "mask",
    "rough",
    "roughness",
    "spec",
    "emissive",
    "emis",
    "ao",
    "metal",
    "metallic",
    "opacity",
    "height",
    "flow",
    "n",
    "r",
    "m",
];
const COLOR_WORDS: &[&str] = &[
    "color",
    "colour",
    "diffuse",
    "albedo",
    "basecolor",
    "dif",
    "col",
];

/// `_color`, `_colour`, `_diffuse`, … followed by the end, `_`, a digit or "and" (as in `_ColorandHeight`).
/// A bare `_col` must not match "_column".
fn looks_like_color(lower: &str) -> bool {
    lower.match_indices('_').any(|(i, _)| {
        let rest = &lower[i + 1..];
        COLOR_WORDS.iter().any(|w| {
            rest.strip_prefix(w).is_some_and(|after| {
                after.is_empty()
                    || after.starts_with('_')
                    || after.starts_with("and")
                    || after.starts_with(|c: char| c.is_ascii_digit())
            })
        })
    })
}

/// A material's base colour map: a texture named like `*_Color` or `*_ColorandHeight`, else shader slots 1 and
/// 11; never a normal, mask or roughness map. Returns the texture SNO and its UV scale.
pub fn color_texture(mat: &MaterialDoc) -> Option<(i64, [f32; 2])> {
    let uber = mat.uber.as_ref()?;
    let mut slot1 = None;
    let mut slot11 = None;
    for e in &uber.textures {
        let Some(tex) = &e.tex else { continue };
        let Some(r) = &tex.texture else { continue };
        let lower = r.name.to_ascii_lowercase();
        let last = lower.rsplit('_').next().unwrap_or(&lower);
        if NOT_COLOR.contains(&last) {
            continue;
        }
        let anim = tex
            .anim
            .first()
            .copied()
            .unwrap_or(TexAnim { u: 1.0, v: 1.0 });
        let scale = [
            if anim.u == 0.0 { 1.0 } else { anim.u },
            if anim.v == 0.0 { 1.0 } else { anim.v },
        ];
        let cand = (r.sno, scale);
        if looks_like_color(&lower) {
            return Some(cand);
        }
        match e.slot {
            1 if slot1.is_none() => slot1 = Some(cand),
            11 if slot11.is_none() => slot11 = Some(cand),
            _ => {}
        }
    }
    slot1.or(slot11)
}

/// What a sub-object's material resolves to (filled in by the caller, which reads Material files).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MaterialInfo {
    pub name: Option<String>,
    pub texture: Option<i64>,
    pub uv: [f32; 2],
    /// The shader map's name, e.g. `speed_tree_8_alpha`.
    pub shader: String,
    /// Shown when the texture can't be drawn (from the texture's `rgbavalAvgColor`).
    pub fallback: Option<[f32; 3]>,
}

// ---- geometry -------------------------------------------------------------------------------------------

/// One drawable piece: `vertices` positions (3 × f32), then UVs (2 × f32), then normals (3 × i8, ±127 = ±1,
/// padded to 4 bytes), then `indices` (u32), starting at `offset` in the model's bytes.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub offset: u32,
    pub vertices: u32,
    pub indices: u32,
    /// 0 = full detail, 1 = the low LOD used far away.
    pub lod: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub texture: Option<i64>,
    pub uv: [f32; 2],
    /// Alpha-tested (leaves, grates); other parts ignore the texture's alpha.
    pub alpha: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<[f32; 3]>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub parts: Vec<Part>,
    /// Bounding radius around the model's origin.
    pub radius: f32,
    /// An editor helper (spawn marker, nav blocker, trigger gizmo): not drawn in game.
    pub helper: bool,
    /// A level-design blockout shape (`UberKit_*`).
    pub greybox: bool,
    #[serde(skip)]
    pub bytes: Vec<u8>,
}

fn half(bits: u16) -> f32 {
    let sign = if bits & 0x8000 != 0 { -1.0f32 } else { 1.0 };
    let exp = i32::from((bits >> 10) & 0x1F);
    let frac = f32::from(bits & 0x3FF);
    match exp {
        0 => sign * frac * 2f32.powi(-24),
        31 => {
            if frac == 0.0 {
                sign * f32::INFINITY
            } else {
                f32::NAN
            }
        }
        _ => sign * (1.0 + frac / 1024.0) * 2f32.powi(exp - 15),
    }
}

fn f32_at(b: &[u8], at: usize) -> f32 {
    f32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

fn f16_at(b: &[u8], at: usize) -> f32 {
    half(u16::from_le_bytes([b[at], b[at + 1]]))
}

fn is_helper_name(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    const PREFIXES: &[&str] = &[
        "symbol_",
        "start_location",
        "markerlocation",
        "marker_",
        "generic_marker",
        "proxy_",
        "invisible",
        "trigger_",
        "nav_",
        "collision_",
        "invis",
    ];
    PREFIXES.iter().any(|p| l.starts_with(p)) || l.contains("nonwalkable") || l.contains("_blocker")
}

fn solid_color(material: &str) -> Option<[f32; 3]> {
    let rest = material.strip_prefix("Solid_")?;
    Some(match rest {
        "Green" => [0.1, 0.8, 0.1],
        "Red" => [0.8, 0.1, 0.1],
        "Blue" => [0.1, 0.2, 0.9],
        _ => [0.8, 0.8, 0.1],
    })
}

/// Decodes LOD 0 and the lowest non-empty LOD of each chunk. `name` is the appearance's name and
/// `materials[i]` the resolved material of `nMaterialIndex` i.
pub fn decode(
    app: &AppearanceDoc,
    name: &str,
    payload: &[u8],
    materials: &[MaterialInfo],
) -> Model {
    let mut model = Model {
        parts: Vec::new(),
        radius: 0.0,
        helper: false,
        greybox: name.starts_with("UberKit_"),
        bytes: Vec::new(),
    };
    for chunk in &app.structure.chunks {
        if let Some(first) = chunk.lods.first() {
            decode_lod(chunk, first, 0, payload, materials, &mut model);
            if let Some(low) = (1..chunk.lods.len())
                .rev()
                .find(|&k| !chunk.lods[k].sub_objects.is_empty())
            {
                decode_lod(chunk, &chunk.lods[low], 1, payload, materials, &mut model);
            }
        }
        if let Some(a) = chunk.aabb {
            model.radius = model.radius.max((a.ext.len() + a.wp.len()) as f32);
        }
    }
    // Debug colours (`Solid_*`, `Transparent_Green` on trigger volumes) and untextured `lambert*` mark
    // shapes the game doesn't draw.
    model.helper = is_helper_name(name)
        || (!model.parts.is_empty()
            && model.parts.iter().all(|p| {
                p.material.as_deref().is_some_and(|m| {
                    m.starts_with("Solid_")
                        || m.starts_with("Transparent")
                        || m.starts_with("lambert")
                })
            }));
    model
}

/// Smooth normals: each vertex gets the sum of its triangles' face normals (weighted by area), normalised,
/// like three.js `computeVertexNormals`. Done here so the page doesn't spend its main thread on it.
fn vertex_normals(positions: &[f32], idx: &[i64]) -> Vec<f32> {
    let mut n = vec![0f32; positions.len()];
    let p = |i: usize| [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
    for t in idx.as_chunks::<3>().0 {
        let [a, b, c] = t.map(|i| i as usize);
        let (pa, pb, pc) = (p(a), p(b), p(c));
        let u = [pc[0] - pb[0], pc[1] - pb[1], pc[2] - pb[2]];
        let v = [pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]];
        let f = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        for i in [a, b, c] {
            for k in 0..3 {
                n[i * 3 + k] += f[k];
            }
        }
    }
    for v in n.as_chunks_mut::<3>().0 {
        let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        if len > 0.0 {
            v.iter_mut().for_each(|x| *x /= len);
        }
    }
    n
}

fn decode_lod(
    chunk: &Chunk,
    lod: &GeoSet,
    tag: u8,
    payload: &[u8],
    materials: &[MaterialInfo],
    model: &mut Model,
) {
    for so in &lod.sub_objects {
        let (Some(vb), Some(ib)) = (
            usize::try_from(so.vertex_buffer)
                .ok()
                .and_then(|i| chunk.vertex_buffers.get(i)),
            usize::try_from(so.index_buffer)
                .ok()
                .and_then(|i| chunk.index_buffers.get(i)),
        ) else {
            continue;
        };
        let stride = vb.stride as usize;
        let pos = vb.elements.iter().find(|e| e.semantic == 0);
        let uv = vb.elements.iter().find(|e| e.semantic == 1);
        let Some(pos) = pos.filter(|e| e.format == 1 || e.format == 10) else {
            continue;
        };
        let pos_size = if pos.format == 1 { 12 } else { 8 };
        let uv =
            uv.filter(|e| (e.format == 7 || e.format == 10) && e.offset as usize + 4 <= stride);
        if stride == 0 || pos.offset as usize + pos_size > stride {
            continue;
        }
        let (Some(vr), Some(ir)) = (
            vb.vertices
                .as_ref()
                .and_then(|v| v.value.range(payload.len())),
            ib.indices
                .as_ref()
                .and_then(|v| v.value.range(payload.len())),
        ) else {
            continue;
        };
        let wide = ib
            .indices
            .as_ref()
            .is_some_and(|i| i.value.ty == "DT_DWORD");
        let verts = &payload[vr];
        let nv = verts.len() / stride;
        let idx_bytes = &payload[ir];
        let isz = if wide { 4 } else { 2 };
        let ni = idx_bytes.len() / isz;
        let index_at = |i: usize| -> i64 {
            let at = i * isz;
            if wide {
                i64::from(u32::from_le_bytes([
                    idx_bytes[at],
                    idx_bytes[at + 1],
                    idx_bytes[at + 2],
                    idx_bytes[at + 3],
                ]))
            } else {
                i64::from(u16::from_le_bytes([idx_bytes[at], idx_bytes[at + 1]]))
            }
        };
        let mat = usize::try_from(so.material)
            .ok()
            .and_then(|i| materials.get(i))
            .cloned()
            .unwrap_or_default();
        if mat
            .name
            .as_deref()
            .is_some_and(|n| n.contains("Shadow_Proxy"))
        {
            continue; // low-poly shadow casters, not drawn
        }
        for seg in &so.segments {
            let (Ok(vo), Ok(vc), Ok(io), Ok(ic)) = (
                usize::try_from(seg.vert_offset / stride as i64),
                usize::try_from(seg.vert_count),
                usize::try_from(seg.index_offset),
                usize::try_from(seg.index_count),
            ) else {
                continue;
            };
            if vc == 0 || ic == 0 || vo + vc > nv || io + ic > ni {
                continue;
            }
            let mut idx: Vec<i64> = (io..io + ic).map(index_at).collect();
            let max = idx.iter().copied().max().unwrap_or(0);
            if max >= vc as i64 {
                // absolute indices: make them relative to the segment
                for i in &mut idx {
                    *i -= vo as i64;
                }
            }
            if idx.iter().any(|&i| i < 0 || i >= vc as i64) {
                continue;
            }
            let mut positions = Vec::with_capacity(vc * 3);
            let mut uvs = Vec::with_capacity(vc * 2);
            for v in 0..vc {
                let base = (vo + v) * stride;
                let at = base + pos.offset as usize;
                if pos.format == 1 {
                    positions.extend([
                        f32_at(verts, at),
                        f32_at(verts, at + 4),
                        f32_at(verts, at + 8),
                    ]);
                } else {
                    positions.extend([
                        f16_at(verts, at),
                        f16_at(verts, at + 2),
                        f16_at(verts, at + 4),
                    ]);
                }
                match uv {
                    Some(u) => {
                        let at = base + u.offset as usize;
                        uvs.extend([f16_at(verts, at), f16_at(verts, at + 2)]);
                    }
                    None => uvs.extend([0.0, 0.0]),
                }
            }
            if positions.iter().any(|p| !p.is_finite()) {
                continue;
            }
            let normals = vertex_normals(&positions, &idx);
            let offset = model.bytes.len() as u32;
            for p in positions.iter().chain(&uvs) {
                model.bytes.extend_from_slice(&p.to_le_bytes());
            }
            // bytes keep the decoded-model cache small; the page reads them as normalised Int8
            model.bytes.extend(
                normals
                    .iter()
                    .map(|n| (n * 127.0).round().clamp(-127.0, 127.0) as i8 as u8),
            );
            while !model.bytes.len().is_multiple_of(4) {
                model.bytes.push(0);
            }
            for i in &idx {
                model.bytes.extend_from_slice(&(*i as u32).to_le_bytes());
            }
            let color = match &mat.name {
                Some(n) if n.starts_with("Solid_") => solid_color(n),
                _ if mat.texture.is_some() => mat.fallback,
                _ => None,
            };
            model.parts.push(Part {
                offset,
                vertices: vc as u32,
                indices: ic as u32,
                lod: tag,
                material: mat.name.clone(),
                texture: mat.texture,
                uv: mat.uv,
                alpha: mat.shader.to_ascii_lowercase().contains("alpha"),
                color,
            });
        }
    }
}

// ---- heightfields ---------------------------------------------------------------------------------------

/// A tile's collision heightfield: `n` × `n` heights (world z), `cell` metres apart, indexed `[ix * n + iy]`.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Heightfield {
    pub n: u32,
    pub cell: f32,
    #[serde(skip)]
    pub heights: Vec<f32>,
}

/// Reads the collision heightfield of a scene appearance (`ptSceneData[0].ptCollisionHeightFields`).
pub fn heightfield(app: &AppearanceDoc, payload: &[u8]) -> Option<Heightfield> {
    let ext = app.structure.scene_data.first()?.heightfields.as_ref()?;
    let r = ext.value.range(payload.len())?;
    let o = r.start;
    let i32_at = |at: usize| -> Option<i32> {
        payload
            .get(at..at + 4)
            .map(|b| i32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    };
    let f32_get = |at: usize| payload.get(at..at + 4).map(|_| f32_at(payload, at));
    let (cx, cy) = (i32_at(o + 40)?, i32_at(o + 44)?);
    let cell = f32_get(o + 48)?;
    let (center, scale) = (f32_get(o + 64)?, f32_get(o + 68)?);
    let samples = usize::try_from(i32_at(o + 80)?).ok()?;
    if cx < 2 || cx != cy || !cell.is_finite() || cell <= 0.0 {
        return None;
    }
    let n = cx as usize;
    if samples.checked_add(n * n * 8)? > payload.len() {
        return None;
    }
    let heights = (0..n * n)
        .map(|i| f32_at(payload, samples + i * 8) * scale + center)
        .collect::<Vec<_>>();
    heights
        .iter()
        .all(|h| h.is_finite())
        .then_some(Heightfield {
            n: n as u32,
            cell,
            heights,
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f16(v: f32) -> [u8; 2] {
        // enough for the small exact values used here
        let bits: u16 = match v {
            0.0 => 0,
            0.5 => 0x3800,
            1.0 => 0x3C00,
            2.0 => 0x4000,
            -1.0 => 0xBC00,
            _ => panic!("add {v}"),
        };
        bits.to_le_bytes()
    }

    #[test]
    fn halves() {
        assert_eq!(half(0x3C00), 1.0);
        assert_eq!(half(0xC000), -2.0);
        assert_eq!(half(0x3555), 0.333_251_95);
        assert!(half(0x7C01).is_nan());
        assert_eq!(half(0x0001), 2f32.powi(-24));
    }

    fn app_json(
        stride: u32,
        vert_off: u64,
        vert_size: u64,
        idx_off: u64,
        idx_size: u64,
        wide: bool,
    ) -> String {
        format!(
            r#"{{"__fileName__":"x__synthetic__","tStructure":{{"ptChunks":[{{
                "aabbBounds":{{"wp":{{"x":0,"y":0,"z":1}},"wvExt":{{"x":3,"y":4,"z":0}}}},
                "ptLODs":[{{"ptSubObjects":[{{"nVertBufferIndex":0,"nIndexBufferIndex":0,"nMaterialIndex":0,
                    "ptSegments":[{{"nVertOffset":{seg_off},"nVertCount":3,"nIndexOffset":3,"nIndexCount":3}}]}}]}},
                    {{"ptSubObjects":[]}}],
                "ptChunkVertexBuffers":[{{"dwVertStride":{stride},"ptVertexElems":[
                    {{"eSemantic":0,"eFormat":10,"nOffset":0}},{{"eSemantic":1,"eFormat":7,"nOffset":8}}],
                    "ptChunkVertices":{{"value":{{"__type__":"x","dataOffset":{vert_off},"dataSize":{vert_size}}}}}}}],
                "ptChunkIndexBuffers":[{{"pdwChunkIndices":{{"value":{{"__type__":"{ity}","dataOffset":{idx_off},"dataSize":{idx_size}}}}}}}]
            }}]}}}}"#,
            seg_off = stride, // the segment starts at vertex 1, given in bytes
            ity = if wide { "DT_DWORD" } else { "DT_WORD" },
        )
    }

    #[test]
    fn decodes_segments_with_byte_offsets_and_absolute_indices() {
        // 4 vertices of 12 bytes: f16 position (x, y, z, w) then f16 uv
        let stride = 12u32;
        let verts: [[f32; 5]; 4] = [
            [2.0, 2.0, 2.0, 0.0, 0.0], // vertex 0 is outside the segment
            [0.0, 0.0, 0.0, 0.0, 0.0],
            [1.0, 0.0, 0.5, 1.0, 0.0],
            [0.0, 1.0, -1.0, 0.0, 1.0],
        ];
        let mut payload = vec![0u8; 16]; // some leading bytes
        let vert_off = payload.len() as u64;
        for v in verts {
            for c in [v[0], v[1], v[2], 0.0, v[3], v[4]] {
                payload.extend(f16(c));
            }
        }
        let idx_off = payload.len() as u64;
        // six u16 indices; the segment uses the last three, absolute (vertices 1..=3)
        for i in [0u16, 0, 0, 1, 2, 3] {
            payload.extend(i.to_le_bytes());
        }
        let json = app_json(stride, vert_off, 48, idx_off, 12, false);
        let app: AppearanceDoc = serde_json::from_str(&json).unwrap();
        let mats = [MaterialInfo {
            name: Some("Rock_A".into()),
            texture: Some(77),
            uv: [2.0, 2.0],
            shader: "speed_tree_8_alpha".into(),
            fallback: Some([0.5, 0.4, 0.3]),
        }];
        let m = decode(&app, "Rock_A", &payload, &mats);
        assert_eq!(m.parts.len(), 1);
        let p = &m.parts[0];
        assert_eq!((p.vertices, p.indices, p.lod), (3, 3, 0));
        assert!(p.alpha);
        assert_eq!(p.texture, Some(77));
        assert_eq!(p.color, Some([0.5, 0.4, 0.3]));
        assert_eq!(m.radius, 6.0);
        assert!(!m.helper && !m.greybox);
        let floats: Vec<f32> = m.bytes[..15 * 4]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect();
        assert_eq!(&floats[3..6], &[1.0, 0.0, 0.5]); // second vertex of the segment
        assert_eq!(&floats[9 + 4..9 + 6], &[0.0, 1.0]); // third uv
        // then one byte normal per vertex (9 bytes, padded to 12): the segment is a single triangle, so all
        // three are its unit face normal
        let normals: Vec<f32> = m.bytes[60..69]
            .iter()
            .map(|&b| f32::from(b as i8) / 127.0)
            .collect();
        for v in normals.chunks(3) {
            assert!((v[0] * v[0] + v[1] * v[1] + v[2] * v[2] - 1.0).abs() < 0.02);
            assert_eq!(v, &normals[..3]);
        }
        assert_eq!(&m.bytes[69..72], &[0, 0, 0]);
        let idx: Vec<u32> = m.bytes[72..]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| u32::from_le_bytes(*b))
            .collect();
        assert_eq!(idx, [0, 1, 2]);
        // shadow proxies are skipped, helpers are flagged
        let mats = [MaterialInfo {
            name: Some("Global_Shadow_Proxy".into()),
            ..MaterialInfo::default()
        }];
        assert!(decode(&app, "Rock_A", &payload, &mats).parts.is_empty());
        let mats = [MaterialInfo {
            name: Some("Solid_Green".into()),
            ..MaterialInfo::default()
        }];
        let m = decode(&app, "Start_Location_01", &payload, &mats);
        assert!(m.helper);
        assert_eq!(m.parts[0].color, Some([0.1, 0.8, 0.1]));
        assert!(decode(&app, "UberKit_Wall", &payload, &[]).greybox);
        // a volume drawn only in a debug colour is a helper whatever it's called
        let mats = [MaterialInfo {
            name: Some("Transparent_Green".into()),
            ..MaterialInfo::default()
        }];
        assert!(decode(&app, "SecretDoor", &payload, &mats).helper);
        // a buffer outside the payload is skipped
        let bad: AppearanceDoc =
            serde_json::from_str(&app_json(stride, 1000, 48, idx_off, 12, false)).unwrap();
        assert!(decode(&bad, "x", &payload, &mats).parts.is_empty());
    }

    #[test]
    fn color_map_pick() {
        let mat = |list: &str| -> MaterialDoc {
            serde_json::from_str(&format!(
                r#"{{"tUberMaterial":{{"ptMatTexList":[{list}]}}}}"#
            ))
            .unwrap()
        };
        let tex = |slot: i64, sno: i64, name: &str| {
            format!(
                r#"{{"eShaderTex":{slot},"tMatTex":{{"snoTex":{{"__raw__":{sno},"name":"{name}"}},"ptTexAnim":[{{"flUScale":2,"flVScale":3}}]}}}}"#
            )
        };
        // a colour name wins over slots; "_column" is not "_col"
        let m = mat(&[
            tex(1, 1, "Cave_Ice_Column_A_normal"),
            tex(3, 2, "Cave_Ice_Column_A_col"),
        ]
        .join(","));
        assert_eq!(color_texture(&m), Some((2, [2.0, 3.0])));
        let m = mat(&[tex(5, 1, "Cave_Ice_Column_A"), tex(11, 2, "Rock_B")].join(","));
        assert_eq!(color_texture(&m), Some((2, [2.0, 3.0])));
        let m = mat(&tex(4, 3, "Sand_Rough_A_ColorandHeight"));
        assert_eq!(color_texture(&m).map(|c| c.0), Some(3));
        let m = mat(&tex(1, 4, "Snow_Mask"));
        assert_eq!(color_texture(&m), None);
        assert!(looks_like_color("wall_diffuse2"));
        assert!(!looks_like_color("cave_ice_column_a"));
    }

    #[test]
    fn reads_heightfields() {
        let mut payload = vec![0u8; 200];
        let base = 8usize;
        payload[base + 40..base + 44].copy_from_slice(&2i32.to_le_bytes());
        payload[base + 44..base + 48].copy_from_slice(&2i32.to_le_bytes());
        payload[base + 48..base + 52].copy_from_slice(&2.5f32.to_le_bytes());
        payload[base + 64..base + 68].copy_from_slice(&10f32.to_le_bytes());
        payload[base + 68..base + 72].copy_from_slice(&0.5f32.to_le_bytes());
        payload[base + 80..base + 84].copy_from_slice(&120i32.to_le_bytes());
        for (i, h) in [0f32, 2.0, 4.0, 6.0].iter().enumerate() {
            payload[120 + i * 8..124 + i * 8].copy_from_slice(&h.to_le_bytes());
        }
        let app: AppearanceDoc = serde_json::from_str(&format!(
            r#"{{"tStructure":{{"ptSceneData":[{{"ptCollisionHeightFields":{{"value":{{"dataOffset":{base},"dataSize":90}}}}}}]}}}}"#
        ))
        .unwrap();
        let hf = heightfield(&app, &payload).unwrap();
        assert_eq!((hf.n, hf.cell), (2, 2.5));
        assert_eq!(hf.heights, [10.0, 11.0, 12.0, 13.0]);
        assert!(heightfield(&app, &payload[..150]).is_none());
        assert!(heightfield(&AppearanceDoc::default(), &payload).is_none());
    }
}
