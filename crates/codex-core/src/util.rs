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

/// A path as a comparable key: components joined with `\`, lower-cased (Windows paths ignore case), no trailing
/// separator. Two spellings of one folder give the same key.
pub fn path_key(path: &Path) -> String {
    const SEP: char = '\\';
    let mut out = String::new();
    for c in path.components() {
        match c {
            Component::Prefix(p) => out.push_str(&p.as_os_str().to_string_lossy()),
            Component::RootDir => out.push(SEP),
            Component::CurDir => {}
            other => {
                if !out.is_empty() && !out.ends_with(SEP) {
                    out.push(SEP);
                }
                out.push_str(&other.as_os_str().to_string_lossy());
            }
        }
    }
    out.to_lowercase()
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

/// A count with thousands separators: `877705` → `877,705`.
pub fn count(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// A byte size for people, in 1024 steps like the UI shows them: `75.1 MB`, `18.7 GB`.
pub fn bytes(n: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = n as f64;
    let mut unit = 0;
    while v >= 1024.0 && unit < UNITS.len() - 1 {
        v /= 1024.0;
        unit += 1;
    }
    match unit {
        0 => format!("{n} B"),
        _ if v >= 100.0 => format!("{v:.0} {}", UNITS[unit]),
        _ => format!("{v:.1} {}", UNITS[unit]),
    }
}

/// Elapsed time for people: `850 ms`, `2.1 s`, `9 min 41 s`.
pub fn elapsed(d: std::time::Duration) -> String {
    let ms = d.as_millis();
    if ms < 1000 {
        format!("{ms} ms")
    } else if ms < 60_000 {
        format!("{:.1} s", ms as f64 / 1000.0)
    } else {
        format!("{} min {} s", ms / 60_000, (ms % 60_000) / 1000)
    }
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

    #[test]
    fn human_numbers() {
        assert_eq!(count(0), "0");
        assert_eq!(count(999), "999");
        assert_eq!(count(1000), "1,000");
        assert_eq!(count(877_705), "877,705");
        assert_eq!(bytes(512), "512 B");
        assert_eq!(bytes(1536), "1.5 KB");
        assert_eq!(bytes(78_800_000), "75.1 MB");
        assert_eq!(bytes(150 * 1024 * 1024), "150 MB");
        assert_eq!(elapsed(std::time::Duration::from_millis(850)), "850 ms");
        assert_eq!(elapsed(std::time::Duration::from_millis(2100)), "2.1 s");
        assert_eq!(elapsed(std::time::Duration::from_secs(581)), "9 min 41 s");
    }
}
