//! Glyph maps for the Textures symbol tools: samples of marked regions with the letter typed under each. The page
//! makes and reads the samples; this keeps them in `<home>/glyphs/<id>.json` (they come from game textures, so
//! never in the repo) and exports or imports one map as a file.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

pub const GLYPHS_DIR: &str = "glyphs";
pub const FORMAT: &str = "horadric-codex-glyphs/1";
const MAX_GLYPHS: usize = 2_000;
const MAX_SIZE: usize = 64;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Glyph {
    pub letter: String,
    pub size: usize,
    pub cells: Vec<f32>,
    /// Where it was marked (texture SNO, name, rectangle); kept as the page wrote it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GlyphMap {
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub glyphs: Vec<Glyph>,
    #[serde(default)]
    pub created: i64,
}

fn dir(home: &Path) -> PathBuf {
    home.join(GLYPHS_DIR)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Every saved glyph map, oldest first.
pub fn list(home: &Path) -> Result<Vec<GlyphMap>> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir(home)) else {
        return Ok(out);
    };
    for e in entries.flatten() {
        let path = e.path();
        if path.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        match std::fs::read_to_string(&path)
            .map_err(anyhow::Error::from)
            .and_then(|t| Ok(serde_json::from_str::<GlyphMap>(&t)?))
        {
            Ok(m) => out.push(m),
            Err(err) => log::warn!(target: "doc", "skipped glyph map {}: {err:#}", path.display()),
        }
    }
    out.sort_by(|a, b| a.created.cmp(&b.created).then_with(|| a.name.cmp(&b.name)));
    Ok(out)
}

fn check(m: &GlyphMap) -> Result<()> {
    if m.name.trim().is_empty() {
        bail!("a glyph map needs a name");
    }
    if m.glyphs.len() > MAX_GLYPHS {
        bail!("a glyph map holds at most {MAX_GLYPHS} glyphs");
    }
    for g in &m.glyphs {
        if g.size == 0 || g.size > MAX_SIZE || g.cells.len() != g.size * g.size {
            bail!(
                "glyph “{}” has {} cells for size {}",
                g.letter,
                g.cells.len(),
                g.size
            );
        }
        if g.letter.chars().count() > 8 {
            bail!("a glyph's letter is at most 8 characters");
        }
    }
    Ok(())
}

/// Saves a map (a new id when its id is empty) and returns it as saved.
pub fn save(home: &Path, mut m: GlyphMap) -> Result<GlyphMap> {
    check(&m)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    if m.id.is_empty() {
        let slug: String = crate::util::slugify(&m.name).chars().take(40).collect();
        m.id = format!(
            "{}-{:x}",
            if slug.is_empty() {
                "glyphs"
            } else {
                slug.as_str()
            },
            now.as_nanos() & 0xffff_ffff
        )
        .trim_start_matches('-')
        .to_string();
    }
    if !valid_id(&m.id) {
        bail!("not a glyph map id: {}", m.id);
    }
    if m.created == 0 {
        m.created = now.as_secs() as i64;
    }
    m.format = FORMAT.to_string();
    std::fs::create_dir_all(dir(home))?;
    crate::util::write_atomic(
        &dir(home).join(format!("{}.json", m.id)),
        serde_json::to_string_pretty(&m)?.as_bytes(),
    )?;
    Ok(m)
}

pub fn remove(home: &Path, id: &str) -> Result<()> {
    if !valid_id(id) {
        bail!("not a glyph map id: {id}");
    }
    match std::fs::remove_file(dir(home).join(format!("{id}.json"))) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Reads an exported map and saves it as a new one.
pub fn import(home: &Path, text: &str) -> Result<GlyphMap> {
    let mut m: GlyphMap = serde_json::from_str(text).context("this isn't a glyph map file")?;
    if !m.format.is_empty() && !m.format.starts_with("horadric-codex-glyphs/") {
        bail!("this isn't a glyph map file ({})", m.format);
    }
    m.id = String::new();
    m.created = 0;
    save(home, m)
}

pub fn export(m: &GlyphMap) -> Result<String> {
    let mut m = m.clone();
    m.format = FORMAT.to_string();
    Ok(serde_json::to_string_pretty(&m)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_round_trip() {
        let home = tempfile::tempdir().unwrap();
        let m = GlyphMap {
            format: String::new(),
            id: String::new(),
            name: "Test runes".into(),
            glyphs: vec![Glyph {
                letter: "A".into(),
                size: 2,
                cells: vec![0.5, -0.5, -0.5, 0.5],
                source: None,
            }],
            created: 0,
        };
        let saved = save(home.path(), m.clone()).unwrap();
        assert!(saved.id.starts_with("test-runes-"));
        assert_eq!(list(home.path()).unwrap(), std::slice::from_ref(&saved));
        let copy = import(home.path(), &export(&saved).unwrap()).unwrap();
        assert_ne!(copy.id, saved.id);
        remove(home.path(), &saved.id).unwrap();
        assert_eq!(list(home.path()).unwrap().len(), 1);
        let mut bad = m;
        bad.glyphs[0].cells.pop();
        assert!(save(home.path(), bad).is_err());
        assert!(import(home.path(), "[]").is_err());
    }
}
