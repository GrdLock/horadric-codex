use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Result, bail};

/// `root` joined with a relative path from the index; refuses anything that could leave `root`.
pub fn inside(root: &Path, relpath: &str) -> Result<PathBuf> {
    let rel = Path::new(relpath);
    if rel.is_absolute() || rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        bail!("unexpected path in the index: {relpath}");
    }
    Ok(root.join(rel))
}

pub fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// File modification time as nanoseconds since the Unix epoch (0 if unknown).
pub fn mtime_nanos(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i64)
        .unwrap_or(0)
}

/// Lower-case ASCII slug for folder names: `3.3.0 own` → `3-3-0-own`.
pub fn slugify(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() { "build".into() } else { out }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inside_refuses_escapes() {
        let root = Path::new(r"C:\data");
        assert!(inside(root, r"base\meta\Quest\a.qst.json").is_ok());
        assert!(inside(root, r"..\x").is_err());
        assert!(inside(root, r"C:\other").is_err());
    }

    #[test]
    fn slugs() {
        assert_eq!(slugify("3.3.0 own"), "3-3-0-own");
        assert_eq!(slugify("  PTR (3.3.0) "), "ptr-3-3-0");
        assert_eq!(slugify("!!"), "build");
    }
}
