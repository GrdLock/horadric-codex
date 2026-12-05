use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};

/// `root` joined with a relative path from the index; refuses anything that could leave `root`.
pub fn inside(root: &Path, relpath: &str) -> Result<PathBuf> {
    let rel = Path::new(relpath);
    if rel.is_absolute() || rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        bail!("unexpected path in the index: {relpath}");
    }
    Ok(root.join(rel))
}

/// `path` with its longest existing part resolved by the file system (junctions and links followed, short names and
/// letter case as stored) and the rest appended. The `\\?\` prefix Windows adds is taken off again, so the result
/// compares with ordinary paths.
pub fn resolve_existing(path: &Path) -> PathBuf {
    let mut existing = path;
    let mut rest = Vec::new();
    loop {
        if let Ok(real) = std::fs::canonicalize(existing) {
            let mut out = strip_verbatim(real);
            out.extend(rest.iter().rev());
            return out;
        }
        match (existing.parent(), existing.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_os_string());
                existing = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

fn strip_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path
    }
}

/// `path` is `root` or inside it, compared by whole components (ignoring case) after both are resolved, so
/// `C:\Exports-2` isn't inside `C:\Exports` and a junction into `root` is.
pub fn path_inside(path: &Path, root: &Path) -> bool {
    let (p, r) = (
        path_key(&resolve_existing(path)),
        path_key(&resolve_existing(root)),
    );
    if r.is_empty() {
        return false;
    }
    let prefix = if r.ends_with('\\') {
        r.clone()
    } else {
        format!("{r}\\")
    };
    p == r || p.starts_with(&prefix)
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

/// An id that can name a file of ours: 1–80 ASCII letters, digits or `-` (no dots, slashes or drive letters).
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Writes a file whole: first to a temp file next to it, named so no other write uses it, then renamed over the
/// target. A reader never sees half a file, and two writes of the same file at once never share a temp file (the last
/// rename wins).
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = path
        .file_name()
        .with_context(|| format!("no file name in {}", path.display()))?;
    let tmp = path.with_file_name(format!(
        "{}.{}-{}.tmp",
        name.to_string_lossy(),
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let written = std::fs::write(&tmp, bytes)
        .with_context(|| format!("writing {}", tmp.display()))
        .and_then(|()| {
            // Windows refuses a rename over a file that another rename is replacing at that moment; try again shortly.
            let mut attempt = 0;
            loop {
                match std::fs::rename(&tmp, path) {
                    Ok(()) => return Ok(()),
                    Err(_) if attempt < 10 => {
                        attempt += 1;
                        std::thread::sleep(Duration::from_millis(10 * attempt));
                    }
                    Err(e) => return Err(e).with_context(|| format!("saving {}", path.display())),
                }
            }
        });
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

static HELD: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
static RELEASED: Condvar = Condvar::new();

/// Held while a settings file is read, changed and written back, so two changes made at once (two windows, a quick
/// double click) don't overwrite each other. Covers this process only. Not re-entrant: take it once per change.
pub struct FileLock(String);

pub fn lock_file(path: &Path) -> FileLock {
    let key = path_key(path);
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    while held.contains(&key) {
        held = RELEASED.wait(held).unwrap_or_else(PoisonError::into_inner);
    }
    held.insert(key.clone());
    FileLock(key)
}

impl Drop for FileLock {
    fn drop(&mut self) {
        HELD.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.0);
        RELEASED.notify_all();
    }
}

/// A search box's text, matched anywhere in a name (case ignored). Display names are matched without their
/// StringList markup, and a number also matches an SNO id.
#[derive(Debug, Clone)]
pub struct TextQuery {
    q: String,
}

impl TextQuery {
    /// None for an empty box.
    pub fn new(text: Option<&str>) -> Option<TextQuery> {
        let q = text?.trim().to_lowercase();
        (!q.is_empty()).then_some(TextQuery { q })
    }

    pub fn hit(&self, s: &str) -> bool {
        s.to_lowercase().contains(&self.q)
            || (s.contains('{') && crate::mapfind::plain(s).to_lowercase().contains(&self.q))
    }

    pub fn hit_opt(&self, s: Option<&str>) -> bool {
        s.is_some_and(|s| self.hit(s))
    }

    /// A file by its internal name, display name or SNO id.
    pub fn hit_file(&self, name: Option<&str>, display: Option<&str>, sno: Option<i64>) -> bool {
        self.hit_opt(name) || self.hit_opt(display) || sno.is_some_and(|n| n.to_string() == self.q)
    }

    pub fn hit_target(&self, t: &crate::entity::Target) -> bool {
        self.hit_file(t.name.as_deref(), t.display.as_deref(), t.sno)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_at_once_never_share_a_temp_file_and_locked_changes_all_land() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        write_atomic(&path, b"0").unwrap();
        std::thread::scope(|s| {
            for _ in 0..8 {
                s.spawn(|| {
                    for _ in 0..25 {
                        let _lock = lock_file(&path);
                        let n: u32 = std::fs::read_to_string(&path).unwrap().parse().unwrap();
                        write_atomic(&path, (n + 1).to_string().as_bytes()).unwrap();
                    }
                });
            }
            // unlocked whole-file writes alongside: each lands whole
            for i in 0..4 {
                let other = dir.path().join("layout.json");
                s.spawn(move || {
                    for j in 0..25 {
                        write_atomic(&other, format!("{{\"w\":{i},\"n\":{j}}}").as_bytes())
                            .unwrap();
                    }
                });
            }
        });
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "200");
        let other: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.path().join("layout.json")).unwrap())
                .unwrap();
        assert_eq!(other["n"], 24);
        let left: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
    }

    #[test]
    fn paths_compare_by_component_after_resolving() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Exports");
        std::fs::create_dir_all(&root).unwrap();
        assert!(path_inside(&root.join("new/deeper"), &root));
        assert!(path_inside(&tmp.path().join("exports").join("x"), &root));
        assert!(!path_inside(&tmp.path().join("Exports-2"), &root));
        let shown = resolve_existing(&root.join("not-yet/made"));
        assert!(
            !shown.to_string_lossy().starts_with(r"\\?\"),
            "{}",
            shown.display()
        );
        assert!(shown.ends_with("not-yet/made"));
        assert_eq!(
            strip_verbatim(PathBuf::from(r"\\?\UNC\server\share\x")),
            PathBuf::from(r"\\server\share\x")
        );
    }

    #[test]
    fn inside_refuses_escapes() {
        let root = Path::new(r"C:\data");
        assert!(inside(root, r"base\meta\Quest\a.qst.json").is_ok());
        assert!(inside(root, r"..\x").is_err());
        assert!(inside(root, r"C:\other").is_err());
    }

    #[test]
    fn text_query_matches_any_part() {
        assert!(TextQuery::new(Some("  ")).is_none());
        let q = TextQuery::new(Some("WHIMSY")).unwrap();
        assert!(q.hit("Test_Whimsyland_Portal"));
        assert!(q.hit_file(
            Some("Test_Portal"),
            Some("{c_gold}Whimsyland{/c}"),
            Some(9001)
        ));
        assert!(!q.hit_file(Some("Test_Portal"), None, Some(9001)));
        assert!(
            TextQuery::new(Some("9001"))
                .unwrap()
                .hit_file(Some("x"), None, Some(9001))
        );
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
