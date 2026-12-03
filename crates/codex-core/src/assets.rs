//! Map assets: models, textures and heightfields, read from the export's JSON (found through the index) and
//! the install's payloads (read-only, through [`Casc`]).
//!
//! Payloads are looked up under the file's own SNO, or under the file named by `__payloadOverride__`
//! (`base/payload/<Group>/<Name>.<ext>`): about one Appearance in six shares another one's geometry.
//! Anything that can't be loaded comes back as a [`Problem`] (encrypted, missing, unsupported format, …)
//! so the map can count it and draw a placeholder.

use std::collections::HashMap;

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::casc::{Casc, CascError, PayloadKind};
use crate::mesh::{self, AppearanceDoc, Heightfield, MaterialDoc, MaterialInfo, Model, SnoRef};
use crate::source::Source;
use crate::tex::{self, Codec, Image, TextureDoc};

/// Why an asset couldn't be loaded.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    /// noJson, noInstall, missing, notLocal, encrypted, unsupported, corrupt, io or empty.
    pub kind: String,
    pub detail: String,
}

impl Problem {
    fn new(kind: &str, detail: impl Into<String>) -> Problem {
        Problem {
            kind: kind.to_string(),
            detail: detail.into(),
        }
    }

    fn casc(err: &CascError) -> Problem {
        Problem::new(err.kind(), err.to_string())
    }
}

/// A material's base colour map, for surfaces drawn from a material alone (terrain layers).
#[derive(Debug, Clone, Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialColor {
    pub name: String,
    pub texture: Option<i64>,
    pub uv: [f32; 2],
    /// The texture's average colour, shown until (or instead of) the texture.
    pub color: Option<[f32; 3]>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedModel {
    pub sno: i64,
    pub name: String,
    /// The SNO whose payload holds the geometry (differs from `sno` with a payload override).
    pub payload_sno: i64,
    pub model: Option<Model>,
    pub problem: Option<Problem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedTexture {
    pub sno: i64,
    pub name: String,
    pub format: Option<u32>,
    #[serde(skip)]
    pub image: Option<Image>,
    pub width: u32,
    pub height: u32,
    /// The mip level the image was decoded from (it may have been scaled down further).
    pub level: Option<usize>,
    /// The texture's stored average colour (`rgbavalAvgColor`).
    pub avg: Option<[f32; 3]>,
    /// How far the decoded image's mean is from `avg` (an automatic decoder check).
    pub avg_error: Option<f32>,
    pub problem: Option<Problem>,
}

/// Reads assets of one build. Material and texture lookups are cached for the loader's lifetime.
/// The export's `base/CoreTOCSharedPayloadsMapping.dat.json`: files whose payload is stored under another
/// file (about 17k textures and 10k appearances). Empty when the export doesn't have it.
#[derive(Debug, Default)]
pub struct SharedPayloads {
    map: HashMap<String, (String, String)>,
}

impl SharedPayloads {
    pub const FILE: &'static str = "CoreTOCSharedPayloadsMapping.dat.json";

    /// Reads the mapping from an export (empty if it isn't there or can't be read).
    pub fn load(src: &Source) -> SharedPayloads {
        let rel = format!("base/{}", Self::FILE);
        let path = src.root().join(&rel);
        let Ok(Some(bytes)) = src.read_opt(&rel) else {
            return SharedPayloads::default();
        };
        let raw: HashMap<String, String> = match serde_json::from_slice(&bytes) {
            Ok(m) => m,
            Err(e) => {
                log::warn!(target: "map", "couldn't read {}: {e}", path.display());
                return SharedPayloads::default();
            }
        };
        let map = raw
            .iter()
            .filter_map(|(from, to)| {
                let (g, n) = parse_override(from)?;
                Some((key(&g, &n), parse_override(to)?))
            })
            .collect();
        SharedPayloads { map }
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    /// The (group, name) whose payload `group/name` uses.
    pub fn get(&self, group: &str, name: &str) -> Option<&(String, String)> {
        self.map.get(&key(group, name))
    }
}

fn key(group: &str, name: &str) -> String {
    format!(
        "{}/{}",
        group.to_ascii_lowercase(),
        name.to_ascii_lowercase()
    )
}

pub struct Assets<'a> {
    conn: &'a Connection,
    src: &'a Source,
    casc: Option<&'a Casc>,
    shared: &'a SharedPayloads,
    materials: HashMap<i64, Option<(MaterialDoc, String)>>,
    averages: HashMap<i64, Option<[f32; 3]>>,
}

impl<'a> Assets<'a> {
    pub fn new(
        conn: &'a Connection,
        src: &'a Source,
        casc: Option<&'a Casc>,
        shared: &'a SharedPayloads,
    ) -> Assets<'a> {
        Assets {
            conn,
            src,
            casc,
            shared,
            materials: HashMap::new(),
            averages: HashMap::new(),
        }
    }

    /// The install the assets are read from, if any.
    pub fn casc(&self) -> Option<&Casc> {
        self.casc
    }

    /// The export file of an SNO: (internal name, path in the export).
    pub fn file(&self, sno: i64) -> Result<Option<(String, String)>> {
        let row: Option<(String, String)> = self
            .conn
            .prepare_cached("SELECT name, relpath FROM file WHERE sno = ?1 ORDER BY id LIMIT 1")?
            .query_row([sno], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        match row {
            Some((name, rel)) => Ok(Some((name, rel))),
            None => Ok(None),
        }
    }

    /// Reads and parses an SNO's export file into `T` (only the fields `T` names are kept).
    pub fn json<T: DeserializeOwned>(&self, sno: i64) -> Result<Option<(String, T)>> {
        let Some((name, rel)) = self.file(sno)? else {
            return Ok(None);
        };
        let Some(bytes) = self.src.read_opt(&rel)? else {
            return Ok(None);
        };
        Ok(Some((name, serde_json::from_slice(&bytes)?)))
    }

    /// The SNO whose payload holds this file's data: the shared-payload mapping's target, else the file named
    /// by its `__payloadOverride__`, else itself.
    pub fn payload_sno(&self, sno: i64, payload_override: Option<&str>) -> Result<i64> {
        let mut target = None;
        if !self.shared.is_empty() {
            let own: Option<(String, String)> = self
                .conn
                .prepare_cached(
                    "SELECT g.name, f.name FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1 LIMIT 1",
                )?
                .query_row([sno], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            target = own.and_then(|(g, n)| self.shared.get(&g, &n).cloned());
        }
        let Some(target) = target.or_else(|| payload_override.and_then(parse_override)) else {
            return Ok(sno);
        };
        let found: Option<i64> = self
            .conn
            .prepare_cached(
                "SELECT f.sno FROM file f JOIN grp g ON g.id = f.grp
                 WHERE g.name = ?1 COLLATE NOCASE AND f.name = ?2 COLLATE NOCASE LIMIT 1",
            )?
            .query_row([target.0, target.1], |r| r.get(0))
            .optional()?;
        Ok(found.unwrap_or(sno))
    }

    /// Reads an SNO's payload (callers resolve shared payloads with [`Assets::payload_sno`] first).
    pub fn payload(&self, sno: i64, kind: PayloadKind) -> Result<Vec<u8>, Problem> {
        let casc = self.casc.ok_or_else(|| {
            Problem::new("noInstall", "no Diablo IV install is set for this build")
        })?;
        let sno = u32::try_from(sno).map_err(|_| Problem::new("missing", "bad SNO"))?;
        casc.read(kind, sno).map_err(|e| Problem::casc(&e))
    }

    fn material(&mut self, r: &SnoRef) -> Result<Option<&(MaterialDoc, String)>> {
        if !self.materials.contains_key(&r.sno) {
            let doc = self.json::<MaterialDoc>(r.sno)?.map(|(_, doc)| {
                let shader = doc
                    .uber
                    .as_ref()
                    .and_then(|u| u.shader_map.as_ref())
                    .map(|s| s.name.clone())
                    .unwrap_or_default();
                (doc, shader)
            });
            self.materials.insert(r.sno, doc);
        }
        Ok(self.materials.get(&r.sno).and_then(Option::as_ref))
    }

    /// A texture's stored average colour; a normal map's flat blue becomes a neutral grey.
    fn average(&mut self, sno: i64) -> Result<Option<[f32; 3]>> {
        if let Some(a) = self.averages.get(&sno) {
            return Ok(*a);
        }
        let avg = self
            .json::<TextureDoc>(sno)?
            .and_then(|(_, d)| d.avg)
            .map(|a| {
                if a.b > 0.85 && (a.r - 0.5).abs() < 0.1 {
                    [0.55, 0.53, 0.5]
                } else {
                    [a.r, a.g, a.b]
                }
            });
        self.averages.insert(sno, avg);
        Ok(avg)
    }

    /// A material's colour map and that texture's average colour (terrain layers use it).
    pub fn material_color(&mut self, r: &SnoRef) -> Result<MaterialColor> {
        let tex = self
            .material(r)?
            .and_then(|(doc, _)| mesh::color_texture(doc));
        let color = match tex {
            Some((t, _)) => self.average(t)?,
            None => None,
        };
        Ok(MaterialColor {
            name: r.name.clone(),
            texture: tex.map(|t| t.0),
            uv: tex.map_or([1.0, 1.0], |t| t.1),
            color,
        })
    }

    /// Resolves each `ptAppearanceMaterials` entry: the first look whose material has a colour map.
    pub fn materials_of(&mut self, app: &AppearanceDoc) -> Result<Vec<MaterialInfo>> {
        let mut out = Vec::with_capacity(app.materials.len());
        for am in &app.materials {
            let mut chosen: Option<MaterialInfo> = None;
            for look in am.looks.iter().take(16) {
                let Some(r) = &look.material else { continue };
                let (tex, shader) = match self.material(r)? {
                    Some((doc, shader)) => (mesh::color_texture(doc), shader.clone()),
                    None => (None, String::new()),
                };
                if chosen.is_none() || tex.is_some() {
                    chosen = Some(MaterialInfo {
                        name: Some(r.name.clone()),
                        texture: tex.map(|t| t.0),
                        uv: tex.map_or([1.0, 1.0], |t| t.1),
                        shader,
                        fallback: None,
                    });
                }
                if tex.is_some() {
                    break;
                }
            }
            let mut info = chosen.unwrap_or_default();
            if let Some(t) = info.texture {
                info.fallback = self.average(t)?;
            }
            out.push(info);
        }
        Ok(out)
    }

    /// Loads an appearance's geometry and material choices.
    pub fn model(&mut self, sno: i64) -> Result<LoadedModel> {
        let Some((name, app)) = self.json::<AppearanceDoc>(sno)? else {
            return Ok(LoadedModel {
                sno,
                name: String::new(),
                payload_sno: sno,
                model: None,
                problem: Some(Problem::new("noJson", "not in this export")),
            });
        };
        let payload_sno = self.payload_sno(sno, app.payload_override.as_deref())?;
        let mut out = LoadedModel {
            sno,
            name: name.clone(),
            payload_sno,
            model: None,
            problem: None,
        };
        let payload = match self.payload(payload_sno, PayloadKind::Payload) {
            Ok(p) => p,
            Err(p) => {
                out.problem = Some(p);
                return Ok(out);
            }
        };
        let materials = self.materials_of(&app)?;
        let model = mesh::decode(&app, &name, &payload, &materials);
        if model.parts.is_empty() {
            out.problem = Some(Problem::new("empty", "no drawable geometry"));
        }
        out.model = Some(model);
        Ok(out)
    }

    /// Loads a texture at the largest mip no bigger than `max_side`.
    pub fn texture(&mut self, sno: i64, max_side: u32) -> Result<LoadedTexture> {
        self.texture_with(
            sno,
            &TextureRequest {
                max_side,
                ..TextureRequest::default()
            },
        )
    }

    /// Loads a texture as asked: one exact mip level, or the largest mip no bigger than `max_side` (falling back
    /// to larger mips when that one isn't stored), optionally decoded with a given layout.
    pub fn texture_with(&mut self, sno: i64, req: &TextureRequest) -> Result<LoadedTexture> {
        let max_side = req.max_side;
        let mut out = LoadedTexture {
            sno,
            name: String::new(),
            format: None,
            image: None,
            width: 0,
            height: 0,
            level: None,
            avg: None,
            avg_error: None,
            problem: None,
        };
        let Some((name, doc)) = self.json::<TextureDoc>(sno)? else {
            out.problem = Some(Problem::new("noJson", "not in this export"));
            return Ok(out);
        };
        out.name = name;
        out.format = Some(doc.format);
        out.avg = doc.avg.map(|a| [a.r, a.g, a.b]);
        let Some(codec) = req.codec.or_else(|| Codec::of(doc.format)) else {
            out.problem = Some(Problem::new(
                "unsupported",
                tex::TexError::Unsupported(doc.format).to_string(),
            ));
            return Ok(out);
        };
        let src = self.payload_sno(sno, doc.payload_override.as_deref())?;
        let mips = doc.mips();
        let tries: Vec<tex::Mip> = match req.level {
            Some(l) => mips.get(l).copied().into_iter().collect(),
            // the wanted mip, else larger ones (scaled down): a texture's low mips aren't always present
            None => match doc.pick(max_side) {
                Some(want) => mips[..=want.level].iter().rev().copied().collect(),
                None => Vec::new(),
            },
        };
        if tries.is_empty() {
            out.problem = Some(Problem::new("empty", "no such mip"));
            return Ok(out);
        }
        let mut last = None;
        for mip in &tries {
            let kind = if mip.low {
                PayloadKind::Paylow
            } else {
                PayloadKind::Payload
            };
            let data = match self.payload(src, kind) {
                Ok(d) => d,
                Err(p) => {
                    last = Some(p);
                    continue;
                }
            };
            let size = codec.mip_bytes(mip.width, mip.height);
            let end = (mip.offset + size).min(data.len());
            let slice = data.get(mip.offset..end).unwrap_or(&[]);
            match tex::decode_as(codec, mip.width, mip.height, slice) {
                Ok(mut img) => {
                    out.level = Some(mip.level);
                    while req.level.is_none()
                        && img.width.max(img.height) > max_side
                        && img.width > 1
                        && img.height > 1
                    {
                        img = halve(&img);
                    }
                    out.avg_error = doc.avg.map(|a| tex::avg_error(&img, a));
                    out.width = img.width;
                    out.height = img.height;
                    out.image = Some(img);
                    return Ok(out);
                }
                Err(e) => last = Some(Problem::new("corrupt", e.to_string())),
            }
        }
        out.problem = last;
        Ok(out)
    }

    /// The collision heightfield of a scene appearance, if it has one.
    pub fn heightfield(&self, sno: i64) -> Result<Result<Option<Heightfield>, Problem>> {
        let Some((_, app)) = self.json::<AppearanceDoc>(sno)? else {
            return Ok(Err(Problem::new("noJson", "not in this export")));
        };
        if app
            .structure
            .scene_data
            .first()
            .and_then(|s| s.heightfields.as_ref())
            .is_none_or(|h| h.value.size == 0)
        {
            return Ok(Ok(None));
        }
        let src = self.payload_sno(sno, app.payload_override.as_deref())?;
        Ok(self
            .payload(src, PayloadKind::Payload)
            .map(|p| mesh::heightfield(&app, &p)))
    }
}

/// What [`Assets::texture_with`] decodes.
#[derive(Debug, Clone)]
pub struct TextureRequest {
    pub max_side: u32,
    /// One exact mip level (not scaled), instead of picking by `max_side`.
    pub level: Option<usize>,
    /// Decode with this layout instead of the format's own (for trying candidates).
    pub codec: Option<Codec>,
}

impl Default for TextureRequest {
    fn default() -> TextureRequest {
        TextureRequest {
            max_side: 512,
            level: None,
            codec: None,
        }
    }
}

/// `base/payload/<Group>/<Name>.<ext>` → (group, name).
fn parse_override(s: &str) -> Option<(String, String)> {
    let rest = s
        .trim()
        .trim_start_matches("base/")
        .trim_start_matches("payload/");
    let (group, file) = rest.split_once('/')?;
    let name = file.rsplit_once('.').map_or(file, |(n, _)| n);
    (!group.is_empty() && !name.is_empty()).then(|| (group.to_string(), name.to_string()))
}

/// Box-filters an image to half its size.
fn halve(img: &Image) -> Image {
    let (w, h) = (img.width as usize, img.height as usize);
    let (nw, nh) = ((w / 2).max(1), (h / 2).max(1));
    let mut rgba = vec![0u8; nw * nh * 4];
    for y in 0..nh {
        for x in 0..nw {
            for k in 0..4 {
                let mut sum = 0u32;
                for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    let (sx, sy) = ((x * 2 + dx).min(w - 1), (y * 2 + dy).min(h - 1));
                    sum += u32::from(img.rgba[(sy * w + sx) * 4 + k]);
                }
                rgba[(y * nw + x) * 4 + k] = ((sum + 2) / 4) as u8;
            }
        }
    }
    Image {
        width: nw as u32,
        height: nh as u32,
        rgba,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn override_names() {
        assert_eq!(
            parse_override("base/payload/Appearance/Amazon_Barrel_02_Dyn.app"),
            Some(("Appearance".into(), "Amazon_Barrel_02_Dyn".into()))
        );
        assert_eq!(
            parse_override("base/payload/Scene/A (B).scn"),
            Some(("Scene".into(), "A (B)".into()))
        );
        assert_eq!(parse_override("nonsense"), None);
    }

    #[test]
    fn halving() {
        let img = Image {
            width: 2,
            height: 2,
            rgba: vec![
                0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255,
            ],
        };
        let h = halve(&img);
        assert_eq!((h.width, h.height), (1, 1));
        assert_eq!(h.rgba, [128, 128, 128, 255]);
    }
}
