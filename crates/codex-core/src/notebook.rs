//! Notebooks: ordered blocks of notes, file cards, snippets, diffs, logic and images for writing up findings.
//! Each one is `<home>/notebooks/<id>.json`, with its images in `<home>/notebooks/<id>/img-<n>.png`. The block
//! format belongs to the UI; this module stores, lists and exports notebooks, and only ever writes inside the
//! app data folder, except for an export, which goes where the user picked.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::Serialize;
use serde_json::Value;

const PNG_MAGIC: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
/// Stands for the export's images folder in Markdown handed to [`export`].
pub const IMAGES_PLACEHOLDER: &str = "{{images}}/";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookInfo {
    pub id: String,
    pub title: String,
    /// Milliseconds since 1970.
    pub updated: i64,
    pub blocks: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    pub path: String,
    /// The images folder, when any image was written.
    pub images_dir: Option<String>,
    pub images: usize,
}

pub fn dir(home: &Path) -> PathBuf {
    home.join("notebooks")
}

/// Ids are made by the UI: lowercase letters, digits and dashes.
pub fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_image(name: &str) -> bool {
    name.strip_prefix("img-")
        .and_then(|r| r.strip_suffix(".png"))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn checked(id: &str) -> Result<&str> {
    if !valid_id(id) {
        bail!("bad notebook id '{id}'");
    }
    Ok(id)
}

fn file(home: &Path, id: &str) -> Result<PathBuf> {
    Ok(dir(home).join(format!("{}.json", checked(id)?)))
}

fn image_dir(home: &Path, id: &str) -> Result<PathBuf> {
    Ok(dir(home).join(checked(id)?))
}

/// Image names (`img-<n>.png`) a text mentions.
fn images_named(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut rest = text;
    while let Some(at) = rest.find("img-") {
        let tail = &rest[at..];
        let digits = tail[4..].bytes().take_while(u8::is_ascii_digit).count();
        let name_len = 4 + digits + 4;
        if digits > 0 && tail.len() >= name_len && &tail[4 + digits..name_len] == ".png" {
            out.insert(tail[..name_len].to_owned());
        }
        rest = &tail[4..];
    }
    out
}

/// Every notebook, most recently changed first. Unreadable files are skipped.
pub fn list(home: &Path) -> Result<Vec<NotebookInfo>> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir(home)) else {
        return Ok(out);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(id) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(".json"))
        else {
            continue;
        };
        if !valid_id(id) {
            continue;
        }
        let Ok(value) = std::fs::read(&path).map(|b| serde_json::from_slice::<Value>(&b)) else {
            continue;
        };
        let Ok(value) = value else { continue };
        out.push(NotebookInfo {
            id: id.to_owned(),
            title: value["title"].as_str().unwrap_or("Untitled").to_owned(),
            updated: value["updated"].as_i64().unwrap_or(0),
            blocks: value["blocks"].as_array().map_or(0, Vec::len),
        });
    }
    out.sort_by(|a, b| {
        b.updated
            .cmp(&a.updated)
            .then_with(|| a.title.cmp(&b.title))
    });
    Ok(out)
}

pub fn load(home: &Path, id: &str) -> Result<Option<Value>> {
    let path = file(home, id)?;
    match std::fs::read(&path) {
        Ok(bytes) => {
            Ok(Some(serde_json::from_slice(&bytes).with_context(|| {
                format!("notebook {id} isn't valid JSON")
            })?))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Writes a notebook (an object with a `title` and a `blocks` array) and deletes images no block mentions.
pub fn save(home: &Path, id: &str, notebook: &Value) -> Result<()> {
    let path = file(home, id)?;
    if !notebook["title"].is_string() || !notebook["blocks"].is_array() {
        bail!("a notebook needs a title and a list of blocks");
    }
    std::fs::create_dir_all(dir(home))?;
    let text = serde_json::to_string(notebook)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &text)?;
    std::fs::rename(&tmp, &path)?;
    let used = images_named(&text);
    if let Ok(entries) = std::fs::read_dir(image_dir(home, id)?) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if valid_image(&name) && !used.contains(&name) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(())
}

/// Deletes a notebook and its images.
pub fn delete(home: &Path, id: &str) -> Result<()> {
    match std::fs::remove_file(file(home, id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    let images = image_dir(home, id)?;
    if images.is_dir() {
        std::fs::remove_dir_all(images)?;
    }
    Ok(())
}

/// Stores a PNG for a notebook and returns its name (`img-<n>.png`, the next free number).
pub fn add_image(home: &Path, id: &str, png: &[u8]) -> Result<String> {
    if !png.starts_with(PNG_MAGIC) {
        bail!("notebook images must be PNG");
    }
    let images = image_dir(home, id)?;
    std::fs::create_dir_all(&images)?;
    let mut n = 1;
    let name = loop {
        let name = format!("img-{n}.png");
        if !images.join(&name).exists() {
            break name;
        }
        n += 1;
    };
    std::fs::write(images.join(&name), png)?;
    Ok(name)
}

pub fn image(home: &Path, id: &str, name: &str) -> Result<Vec<u8>> {
    if !valid_image(name) {
        bail!("bad image name '{name}'");
    }
    Ok(std::fs::read(image_dir(home, id)?.join(name))?)
}

/// Percent-encodes what Markdown link targets can't hold as is.
fn url_part(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        match c {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '-' | '_' | '.' | '~' => out.push(c),
            _ => {
                let mut buf = [0u8; 4];
                for b in c.encode_utf8(&mut buf).bytes() {
                    out.push_str(&format!("%{b:02X}"));
                }
            }
        }
    }
    out
}

/// Writes `markdown` to `target` and the images it names into `<stem> images/` beside it, with
/// [`IMAGES_PLACEHOLDER`] turned into that folder's (encoded) name.
pub fn export(home: &Path, id: &str, markdown: &str, target: &Path) -> Result<Exported> {
    let named = images_named(markdown);
    let stem = target
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("notebook")
        .to_owned();
    let folder = format!("{stem} images");
    let parent = target.parent().unwrap_or(Path::new("."));
    let mut copied = 0;
    if !named.is_empty() {
        let from = image_dir(home, id)?;
        let to = parent.join(&folder);
        std::fs::create_dir_all(&to)?;
        for name in &named {
            let src = from.join(name);
            if src.is_file() {
                std::fs::copy(&src, to.join(name))?;
                copied += 1;
            }
        }
    }
    let text = markdown.replace(IMAGES_PLACEHOLDER, &format!("{}/", url_part(&folder)));
    std::fs::write(target, text)?;
    Ok(Exported {
        path: target.display().to_string(),
        images_dir: (copied > 0).then(|| parent.join(&folder).display().to_string()),
        images: copied,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];

    #[test]
    fn ids_and_image_names() {
        assert!(valid_id("nb-k3x9-01"));
        assert!(!valid_id("../x") && !valid_id("A") && !valid_id(""));
        assert!(
            valid_image("img-12.png") && !valid_image("img-.png") && !valid_image("img-1.png.exe")
        );
        let named = images_named("![a]({{images}}/img-2.png) img-x.png img-10.png img-3.pn");
        assert_eq!(
            named.into_iter().collect::<Vec<_>>(),
            ["img-10.png", "img-2.png"]
        );
        assert_eq!(url_part("My notes images"), "My%20notes%20images");
    }

    #[test]
    fn store_list_prune_export_delete() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        assert!(list(home).unwrap().is_empty());
        assert!(load(home, "nb-1").unwrap().is_none());

        let a = add_image(home, "nb-1", PNG).unwrap();
        let b = add_image(home, "nb-1", PNG).unwrap();
        assert_eq!((a.as_str(), b.as_str()), ("img-1.png", "img-2.png"));
        assert!(add_image(home, "nb-1", b"GIF89a").is_err());

        let nb = json!({"title": "Findings", "updated": 5, "blocks": [{"type": "image", "image": "img-2.png"}]});
        save(home, "nb-1", &nb).unwrap();
        save(
            home,
            "nb-2",
            &json!({"title": "Older", "updated": 1, "blocks": []}),
        )
        .unwrap();
        assert!(save(home, "nb-3", &json!({"blocks": []})).is_err());
        // img-1 isn't used by any block, so saving dropped it
        assert!(image(home, "nb-1", "img-1.png").is_err());
        assert_eq!(image(home, "nb-1", "img-2.png").unwrap(), PNG);

        let all = list(home).unwrap();
        assert_eq!(
            all.iter()
                .map(|n| (n.id.as_str(), n.blocks))
                .collect::<Vec<_>>(),
            [("nb-1", 1), ("nb-2", 0)]
        );
        assert_eq!(load(home, "nb-1").unwrap().unwrap()["title"], "Findings");

        let out_dir = tmp.path().join("out");
        std::fs::create_dir_all(&out_dir).unwrap();
        let target = out_dir.join("My notes.md");
        let done = export(
            home,
            "nb-1",
            "# Findings\n\n![x]({{images}}/img-2.png)\n",
            &target,
        )
        .unwrap();
        assert_eq!(done.images, 1);
        let text = std::fs::read_to_string(&target).unwrap();
        assert!(
            text.contains("![x](My%20notes%20images/img-2.png)"),
            "{text}"
        );
        assert!(out_dir.join("My notes images").join("img-2.png").is_file());

        delete(home, "nb-1").unwrap();
        assert!(load(home, "nb-1").unwrap().is_none());
        assert!(!dir(home).join("nb-1").exists());
        assert!(delete(home, "../evil").is_err());
    }
}
