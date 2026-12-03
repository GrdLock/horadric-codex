//! The texture viewer: what a Texture file holds (format, mips, atlas frames), a name list of textures, and
//! the atlas frame an entity uses as its icon (through its `h*` image handles).
//!
//! Pixels come from the install through [`Assets`]; everything else is the export's JSON and the index.

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::assets::{Assets, LoadedTexture};
use crate::casc::PayloadKind;
use crate::tex::{Codec, Image, TextureDoc};

#[derive(Deserialize)]
struct TextureMeta {
    #[serde(flatten)]
    doc: TextureDoc,
    #[serde(rename = "dwDepth", default)]
    depth: Option<u32>,
    #[serde(rename = "dwFaceCount", default)]
    faces: Option<u32>,
    #[serde(rename = "ptFrame", default)]
    frames: Vec<FrameDoc>,
}

#[derive(Deserialize)]
struct FrameDoc {
    #[serde(rename = "hImageHandle", default)]
    handle: i64,
    #[serde(rename = "flU0", default)]
    u0: f32,
    #[serde(rename = "flV0", default)]
    v0: f32,
    #[serde(rename = "flU1", default)]
    u1: f32,
    #[serde(rename = "flV1", default)]
    v1: f32,
    #[serde(rename = "flTrimU0", default)]
    tu0: f32,
    #[serde(rename = "flTrimV0", default)]
    tv0: f32,
    #[serde(rename = "flTrimU1", default)]
    tu1: f32,
    #[serde(rename = "flTrimV1", default)]
    tv1: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MipInfo {
    pub level: usize,
    pub width: u32,
    pub height: u32,
    pub offset: usize,
    pub size: usize,
    /// Stored in `paylow` rather than `payload`.
    pub low: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameInfo {
    pub index: usize,
    pub handle: i64,
    /// u0, v0, u1, v1 (0..1, v down).
    pub uv: [f32; 4],
    /// The trimmed rectangle inside the frame, as stored.
    pub trim: [f32; 4],
    /// Files that name this handle.
    pub used_by: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stored {
    pub payload: bool,
    pub paylow: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureInfo {
    pub sno: i64,
    pub name: String,
    pub format: u32,
    /// The decoder used for this format, `None` when the format isn't identified.
    pub codec: Option<Codec>,
    pub width: u32,
    pub height: u32,
    pub depth: u32,
    pub faces: u32,
    pub mips: Vec<MipInfo>,
    pub frames: Vec<FrameInfo>,
    /// `rgbavalAvgColor`.
    pub avg: Option<[f32; 4]>,
    /// The SNO whose payloads hold the pixels (another texture's when they're shared).
    pub payload_sno: i64,
    /// Which payloads the install lists; `None` without an install.
    pub stored: Option<Stored>,
}

/// Reads a texture's description, or `None` when the SNO has no Texture file in this export.
pub fn info(assets: &Assets, conn: &Connection, sno: i64) -> Result<Option<TextureInfo>> {
    let group: Option<String> = conn
        .prepare_cached(
            "SELECT g.name FROM file f JOIN grp g ON g.id = f.grp WHERE f.sno = ?1 LIMIT 1",
        )?
        .query_row([sno], |r| r.get(0))
        .optional()?;
    if group.as_deref() != Some("Texture") {
        return Ok(None);
    }
    let Some((name, meta)) = assets.json::<TextureMeta>(sno)? else {
        return Ok(None);
    };
    let doc = &meta.doc;
    let payload_sno = assets.payload_sno(sno, doc.payload_override.as_deref())?;
    let stored = assets.casc().map(|c| {
        let s = u32::try_from(payload_sno).unwrap_or(0);
        Stored {
            payload: c.has(PayloadKind::Payload, s),
            paylow: c.has(PayloadKind::Paylow, s),
        }
    });
    let mut used =
        conn.prepare_cached("SELECT count(DISTINCT src) FROM hash_link WHERE hash = ?1")?;
    let mut frames = Vec::with_capacity(meta.frames.len());
    for (index, f) in meta.frames.iter().enumerate() {
        let used_by = if f.handle == 0 {
            0
        } else {
            used.query_row([f.handle], |r| r.get(0))?
        };
        frames.push(FrameInfo {
            index,
            handle: f.handle,
            uv: [f.u0, f.v0, f.u1, f.v1],
            trim: [f.tu0, f.tv0, f.tu1, f.tv1],
            used_by,
        });
    }
    Ok(Some(TextureInfo {
        sno,
        name,
        format: doc.format,
        codec: Codec::of(doc.format),
        width: doc.width,
        height: doc.height,
        depth: meta.depth.unwrap_or(1).max(1),
        faces: meta.faces.unwrap_or(1).max(1),
        mips: doc
            .mips()
            .into_iter()
            .map(|m| MipInfo {
                level: m.level,
                width: m.width,
                height: m.height,
                offset: m.offset,
                size: m.size,
                low: m.low,
            })
            .collect(),
        frames,
        avg: doc.avg.map(|a| [a.r, a.g, a.b, a.a]),
        payload_sno,
        stored,
    }))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureRow {
    pub sno: i64,
    pub name: String,
    /// Atlas frames (0 for plain textures).
    pub frames: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureList {
    pub total: i64,
    pub offset: i64,
    pub rows: Vec<TextureRow>,
}

/// Texture files whose name contains `query` (or whose SNO is `query`), by name. `atlases` keeps only textures
/// with atlas frames (icons and UI art).
pub fn list(
    conn: &Connection,
    query: &str,
    atlases: bool,
    offset: i64,
    limit: i64,
) -> Result<TextureList> {
    let q = query.trim();
    let pattern = format!(
        "%{}%",
        q.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let sno: i64 = q.parse().unwrap_or(-1);
    let filter = format!(
        "FROM file f JOIN grp g ON g.id = f.grp
         WHERE g.name = 'Texture' AND (f.name LIKE ?1 ESCAPE '\\' OR f.sno = ?2){}",
        if atlases {
            " AND EXISTS (SELECT 1 FROM image i WHERE i.tex = f.id)"
        } else {
            ""
        }
    );
    let total: i64 = conn.query_row(
        &format!("SELECT count(*) {filter}"),
        params![pattern, sno],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "SELECT f.sno, f.name, (SELECT count(*) FROM image i WHERE i.tex = f.id) {filter}
         ORDER BY (f.sno = ?2) DESC, f.name COLLATE NOCASE LIMIT ?3 OFFSET ?4"
    ))?;
    let rows = stmt
        .query_map(params![pattern, sno, limit, offset], |r| {
            Ok(TextureRow {
                sno: r.get(0)?,
                name: r.get(1)?,
                frames: r.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(TextureList {
        total,
        offset,
        rows,
    })
}

/// An atlas frame an entity shows as its icon.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IconRef {
    pub handle: i64,
    /// The field that holds the handle.
    pub path: String,
    pub texture: i64,
    pub frame: i64,
    pub uv: [f32; 4],
}

/// How good a field is as "the" icon: lower is better; `None` for UI chrome.
fn icon_rank(path: &str) -> Option<u8> {
    if path.contains("tTemplates") || path.contains("hImageFrame") {
        return None;
    }
    let leaf = path.rsplit('.').next().unwrap_or(path);
    Some(match leaf {
        "hDefaultImage" => 0,
        "hIconNormal" | "hIcon" | "hIconImage" | "hIconOverride" => 1,
        "hIconRound" | "hImage" | "hCardImage" => 2,
        "hStoreIconOverride" | "hVendorIcon" => 3,
        "hCategoryIcon" | "hFemaleImage" => 4,
        "hMinimapIcon" => 6,
        _ => 5,
    })
}

/// The best atlas frame among an entity's image handles, if it has any.
pub fn icon_of(conn: &Connection, file_id: i64) -> Result<Option<IconRef>> {
    let mut stmt = conn.prepare_cached(
        "SELECT h.hash, p.path, f.sno, i.frame, i.u0, i.v0, i.u1, i.v1
         FROM hash_link h JOIN image i ON i.handle = h.hash JOIN file f ON f.id = i.tex
         JOIN path p ON p.id = h.path
         WHERE h.src = ?1",
    )?;
    let mut best: Option<(u8, IconRef)> = None;
    let rows = stmt.query_map([file_id], |r| {
        Ok(IconRef {
            handle: r.get(0)?,
            path: r.get(1)?,
            texture: r.get(2)?,
            frame: r.get(3)?,
            uv: [
                r.get::<_, Option<f64>>(4)?.unwrap_or(0.0) as f32,
                r.get::<_, Option<f64>>(5)?.unwrap_or(0.0) as f32,
                r.get::<_, Option<f64>>(6)?.unwrap_or(1.0) as f32,
                r.get::<_, Option<f64>>(7)?.unwrap_or(1.0) as f32,
            ],
        })
    })?;
    for row in rows {
        let icon = row?;
        let Some(rank) = icon_rank(&icon.path) else {
            continue;
        };
        if best.as_ref().is_none_or(|(r, _)| rank < *r) {
            best = Some((rank, icon));
        }
    }
    Ok(best.map(|(_, i)| i))
}

/// The frame a handle names, if any texture of this build has it.
pub fn frame_of_handle(conn: &Connection, handle: i64) -> Result<Option<IconRef>> {
    Ok(conn
        .prepare_cached(
            "SELECT f.sno, i.frame, i.u0, i.v0, i.u1, i.v1 FROM image i JOIN file f ON f.id = i.tex
             WHERE i.handle = ?1 LIMIT 1",
        )?
        .query_row([handle], |r| {
            Ok(IconRef {
                handle,
                path: String::new(),
                texture: r.get(0)?,
                frame: r.get(1)?,
                uv: [
                    r.get::<_, Option<f64>>(2)?.unwrap_or(0.0) as f32,
                    r.get::<_, Option<f64>>(3)?.unwrap_or(0.0) as f32,
                    r.get::<_, Option<f64>>(4)?.unwrap_or(1.0) as f32,
                    r.get::<_, Option<f64>>(5)?.unwrap_or(1.0) as f32,
                ],
            })
        })
        .optional()?)
}

/// Cuts a UV rectangle out of an image (at least one pixel).
pub fn crop(img: &Image, uv: [f32; 4]) -> Image {
    let (w, h) = (img.width as f32, img.height as f32);
    let clamp = |v: f32, max: u32| (v.max(0.0) as u32).min(max);
    let x0 = clamp((uv[0].min(uv[2]) * w).floor(), img.width - 1);
    let y0 = clamp((uv[1].min(uv[3]) * h).floor(), img.height - 1);
    let x1 = clamp((uv[0].max(uv[2]) * w).ceil(), img.width).max(x0 + 1);
    let y1 = clamp((uv[1].max(uv[3]) * h).ceil(), img.height).max(y0 + 1);
    let (cw, ch) = (x1 - x0, y1 - y0);
    let mut rgba = Vec::with_capacity((cw * ch * 4) as usize);
    for y in y0..y1 {
        let start = ((y * img.width + x0) * 4) as usize;
        rgba.extend_from_slice(&img.rgba[start..start + (cw * 4) as usize]);
    }
    Image {
        width: cw,
        height: ch,
        rgba,
    }
}

/// The longest texture side to decode so that a frame is at least `side` pixels across (or the full size).
fn frame_max_side(uv: [f32; 4], width: u32, height: u32, side: u32) -> u32 {
    let long_full = width.max(height);
    let frame = ((uv[2] - uv[0]).abs() * width as f32).max((uv[3] - uv[1]).abs() * height as f32);
    if frame <= side as f32 {
        return long_full;
    }
    // mips (and the scaling after them) halve the size, so stop at the last halving still big enough
    let need = (long_full as f32 * side as f32 / frame).ceil() as u32;
    let mut m = long_full;
    while m / 2 >= need.max(16) {
        m /= 2;
    }
    m
}

/// A frame of an atlas, decoded at a mip where it's at least `side` pixels across (when the texture has one).
pub fn frame_image(
    assets: &mut Assets,
    texture: i64,
    uv: [f32; 4],
    side: u32,
) -> Result<LoadedTexture> {
    let full = assets
        .json::<TextureDoc>(texture)?
        .map(|(_, d)| (d.width.max(1), d.height.max(1)));
    let max_side = match full {
        Some((w, h)) => frame_max_side(uv, w, h, side),
        None => 4096,
    };
    let mut t = assets.texture(texture, max_side)?;
    if let Some(img) = t.image.take() {
        let c = crop(&img, uv);
        t.width = c.width;
        t.height = c.height;
        t.image = Some(c);
    }
    Ok(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crops_a_frame() {
        // 4x2 image, pixel value = x + 10y
        let mut rgba = Vec::new();
        for y in 0..2u8 {
            for x in 0..4u8 {
                rgba.extend_from_slice(&[x + 10 * y, 0, 0, 255]);
            }
        }
        let img = Image {
            width: 4,
            height: 2,
            rgba,
        };
        let c = crop(&img, [0.5, 0.5, 1.0, 1.0]);
        assert_eq!((c.width, c.height), (2, 1));
        assert_eq!(c.rgba[0], 12);
        assert_eq!(c.rgba[4], 13);
        // an empty rectangle still gives a pixel
        let c = crop(&img, [1.0, 1.0, 1.0, 1.0]);
        assert_eq!((c.width, c.height), (1, 1));
        assert_eq!(c.rgba[0], 13);
    }

    #[test]
    fn frames_decide_the_mip() {
        // a 120x177 frame in a tall 256x1472 atlas, for an 80 px icon: at least 1472 * 80 / 176.6 = 667 on the
        // long side, so one halving (736) and the frame comes out 88 px tall (not shrunk to fit 1472 into 256)
        assert_eq!(frame_max_side([0.48, 0.37, 0.95, 0.49], 256, 1472, 80), 736);
        // a frame smaller than asked: full size
        assert_eq!(frame_max_side([0.0, 0.0, 0.1, 0.1], 256, 256, 80), 256);
    }

    #[test]
    fn icon_fields_rank() {
        assert_eq!(icon_rank(".tInvImages[].hDefaultImage"), Some(0));
        assert!(icon_rank(".hIconNormal") < icon_rank(".hMinimapIcon"));
        assert_eq!(
            icon_rank(
                ".tTemplates[].arChildren[].hOptionalUIWindowStyleFields.hImageFrame.hImageHandle"
            ),
            None
        );
    }
}
