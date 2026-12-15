//! Getting and updating a copy of the community d4data repository (DiabloTools/d4data) with Git for Windows.
//!
//! Clones and updates run only when the user asks for them. The app writes a clone only into a folder the user picks
//! for that purpose (new or empty) and records it in `<home>/d4data-clones.json`; updates are refused for any clone it
//! didn't make, for clones with local edits, and a clone never goes inside a build's export folder or a game install.
//! Updating mirrors the usual manual steps: fetch the latest commit only, check it out, then drop the old commit's
//! objects to free the disk space.
//!
//! The new-commit check (at most daily, on by default, off in Settings → Updates) asks the remote for its latest
//! commit with `git ls-remote` (nothing is downloaded) and compares it with the clones the app made from that remote;
//! it runs only while there is such a clone, and never changes one: the user updates from the result.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

pub const REMOTE: &str = "https://github.com/DiabloTools/d4data.git";
pub const BRANCH: &str = "master";
/// About what a clone takes on disk: ~0.7 GB of packed history (one commit) plus ~20 GB of files.
pub const CLONE_BYTES: u64 = 21 * GIB;
/// Free space asked for before a clone starts (the clone plus some room).
pub const NEEDED_BYTES: u64 = 24 * GIB;
const GIB: u64 = 1 << 30;
const REGISTRY_FILE: &str = "d4data-clones.json";
const CHECK_FILE: &str = "d4data-check.json";
/// How long the new-commit check waits for the remote.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    pub path: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    /// ISO date of the commit.
    pub date: String,
    pub subject: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneStatus {
    pub folder: String,
    pub exists: bool,
    pub is_repo: bool,
    /// Its `origin` is DiabloTools/d4data.
    pub is_d4data: bool,
    /// Made by this app, so the app may update it.
    pub made_by_app: bool,
    pub remote: Option<String>,
    pub head: Option<Commit>,
    /// `buildVersion.txt` at the top of the clone.
    pub version: Option<String>,
    /// Tracked files changed in the folder (an update refuses to run while there are any).
    pub local_edits: Option<usize>,
    /// The export folder inside the clone, to add as a build.
    pub json_folder: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneTarget {
    /// Where the clone would go: the picked folder when it's new or empty, else `<picked>\d4data`.
    pub folder: String,
    /// Free space on that drive, when it can be read.
    pub free_bytes: Option<u64>,
    pub needed_bytes: u64,
}

/// One progress line from git (`Receiving objects:  45% (123/456), 1.20 GiB | 10.00 MiB/s`).
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// What git is doing (`Receiving objects`, `Updating files`, …) or a step name of ours.
    pub phase: String,
    pub percent: Option<f32>,
    pub done: Option<u64>,
    pub total: Option<u64>,
    /// Bytes received so far, as git writes it (`1.20 GiB`).
    pub received: Option<String>,
    pub rate: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub status: CloneStatus,
    /// An update found nothing new.
    pub up_to_date: bool,
    pub before: Option<String>,
}

// ---------- git ----------

/// Settings every git run gets: no hooks, no fsmonitor command and no signature checks, whatever the clone's own
/// config says, so git never starts a program the clone names.
const SAFE_CONFIG: [&str; 6] = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=NUL",
    "-c",
    "log.showSignature=false",
];

fn command(git: &Path) -> Command {
    let mut c = crate::sys::command(git);
    // English messages (progress is parsed), never a credential prompt, and no index refresh written by read-only
    // commands such as `status`.
    c.args(SAFE_CONFIG)
        .env("LC_ALL", "C")
        .env("LANGUAGE", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null());
    c
}

/// Git for Windows, from PATH or its usual install folder. Found once per session (a miss is looked up again, so
/// installing git while the app runs is picked up).
pub fn find_git() -> Option<GitInfo> {
    static FOUND: Mutex<Option<GitInfo>> = Mutex::new(None);
    if let Some(info) = FOUND.lock().ok().and_then(|g| g.clone())
        && (info.path == "git" || Path::new(&info.path).is_file())
    {
        return Some(info);
    }
    let info = look_for_git();
    if let Ok(mut g) = FOUND.lock() {
        g.clone_from(&info);
    }
    info
}

fn look_for_git() -> Option<GitInfo> {
    let mut candidates = vec![PathBuf::from("git")];
    for var in ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(var) {
            let base = PathBuf::from(base);
            candidates.push(base.join(r"Git\cmd\git.exe"));
            candidates.push(base.join(r"Programs\Git\cmd\git.exe"));
        }
    }
    candidates.into_iter().find_map(|path| {
        let out = command(&path).arg("--version").output().ok()?;
        out.status.success().then(|| GitInfo {
            path: path.display().to_string(),
            version: String::from_utf8_lossy(&out.stdout).trim().to_owned(),
        })
    })
}

/// Runs a short git command in `dir` and returns its trimmed stdout, or None when it fails.
fn git_text(git: &Path, dir: &Path, args: &[&str]) -> Option<String> {
    let out = command(git).arg("-C").arg(dir).args(args).output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

/// Parses one git progress line.
pub fn parse_progress(line: &str) -> Option<Progress> {
    let line = line.trim().trim_start_matches("remote:").trim();
    let (phase, rest) = line.split_once(':')?;
    let rest = rest.trim();
    let pct_end = rest.find('%')?;
    let percent: f32 = rest[..pct_end].trim().parse().ok()?;
    let mut p = Progress {
        phase: phase.trim().to_owned(),
        percent: Some(percent),
        ..Progress::default()
    };
    let after = &rest[pct_end + 1..];
    if let (Some(open), Some(close)) = (after.find('('), after.find(')')) {
        if let Some((done, total)) = after[open + 1..close].split_once('/') {
            p.done = done.trim().parse().ok();
            p.total = total.trim().parse().ok();
        }
        // `, 1.20 GiB | 10.00 MiB/s` or `, done.` or both
        let tail = after[close + 1..].trim().trim_start_matches(',').trim();
        let tail = tail
            .strip_suffix("done.")
            .unwrap_or(tail)
            .trim()
            .trim_end_matches(',')
            .trim();
        if !tail.is_empty() {
            let mut parts = tail.split('|').map(str::trim);
            p.received = parts.next().filter(|s| !s.is_empty()).map(str::to_owned);
            p.rate = parts.next().filter(|s| !s.is_empty()).map(str::to_owned);
        }
    }
    Some(p)
}

/// Ends a child process and everything it started. Git for Windows runs a launcher that starts the real git, and a
/// clone starts more helpers (`git-remote-https`, `index-pack`), so killing only the child would leave them running.
/// Ends the tree directly (`sys::terminate_tree`, at once); System32's `taskkill /T /F` (2–3 s to start on a busy PC)
/// only when the process list can't be read; then a plain kill in case neither worked.
pub fn kill_tree(child: &mut std::process::Child) {
    #[cfg(windows)]
    if !crate::sys::terminate_tree(child.id()) {
        let _ = crate::sys::command(crate::sys::system32("taskkill.exe"))
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Runs a command, handing each stderr line (split at CR or LF) to `on_line`; ends the whole process tree when
/// `cancel` is set and returns "cancelled" at once, without waiting for the stderr reader (a stray helper could
/// keep the pipe open).
fn run_streaming(
    mut cmd: Command,
    cancel: &AtomicBool,
    on_line: &mut dyn FnMut(String),
) -> Result<std::process::ExitStatus> {
    let mut child = cmd
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("couldn't start git")?;
    let mut stderr = child.stderr.take().context("no stderr from git")?;
    let (tx, rx) = mpsc::channel::<String>();
    let reader = std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut line = Vec::new();
        while let Ok(n) = stderr.read(&mut buf) {
            if n == 0 {
                break;
            }
            for &b in &buf[..n] {
                if b == b'\r' || b == b'\n' {
                    if !line.is_empty() {
                        let _ = tx.send(String::from_utf8_lossy(&line).into_owned());
                        line.clear();
                    }
                } else {
                    line.push(b);
                }
            }
        }
        if !line.is_empty() {
            let _ = tx.send(String::from_utf8_lossy(&line).into_owned());
        }
    });
    loop {
        while let Ok(line) = rx.try_recv() {
            on_line(line);
        }
        if cancel.load(Ordering::Relaxed) {
            kill_tree(&mut child);
            // the reader ends by itself once the last handle to the pipe closes; don't wait for it
            drop(reader);
            bail!("cancelled");
        }
        if let Some(status) = child.try_wait()? {
            // a helper that outlived git could hold the pipe; give the reader a moment, never forever
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            while !reader.is_finished() && std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(20));
            }
            for line in rx.try_iter() {
                on_line(line);
            }
            return Ok(status);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Runs git with progress on stderr, reporting each progress line; kills it when `cancel` is set.
fn run_with_progress(
    git: &Path,
    dir: Option<&Path>,
    args: &[&str],
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(&Progress),
) -> Result<()> {
    let mut cmd = command(git);
    if let Some(dir) = dir {
        cmd.arg("-C").arg(dir);
    }
    cmd.args(args);
    let mut tail: Vec<String> = Vec::new();
    let status = run_streaming(cmd, cancel, &mut |line| match parse_progress(&line) {
        Some(p) => on_progress(&p),
        None => {
            tail.push(line);
            if tail.len() > 8 {
                tail.remove(0);
            }
        }
    })?;
    if !status.success() {
        let detail = tail
            .iter()
            .filter(|l| !l.trim().is_empty())
            .cloned()
            .collect::<Vec<_>>()
            .join(" ");
        bail!(
            "git {} failed{}",
            args.iter()
                .find(|a| !a.starts_with('-') && !a.contains('='))
                .copied()
                .unwrap_or(""),
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        );
    }
    Ok(())
}

// ---------- the list of clones the app made ----------

#[derive(Debug, Default, Serialize, Deserialize)]
struct Registry {
    #[serde(default)]
    clones: Vec<String>,
}

fn key(path: &Path) -> String {
    path.components()
        .collect::<PathBuf>()
        .display()
        .to_string()
        .trim_end_matches(['\\', '/'])
        .to_lowercase()
}

fn read_registry(home: &Path) -> Registry {
    std::fs::read(home.join(REGISTRY_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn write_registry(home: &Path, reg: &Registry) -> Result<()> {
    std::fs::create_dir_all(home)?;
    crate::util::write_atomic(&home.join(REGISTRY_FILE), &serde_json::to_vec_pretty(reg)?)
}

/// Clones this app made, in the order they were made.
pub fn clones(home: &Path) -> Vec<String> {
    read_registry(home).clones
}

pub fn made_by_app(home: &Path, folder: &Path) -> bool {
    let k = key(folder);
    read_registry(home)
        .clones
        .iter()
        .any(|c| key(Path::new(c)) == k)
}

fn remember(home: &Path, folder: &Path) -> Result<()> {
    let _lock = crate::util::lock_file(&home.join(REGISTRY_FILE));
    let mut reg = read_registry(home);
    if !reg.clones.iter().any(|c| key(Path::new(c)) == key(folder)) {
        reg.clones.push(folder.display().to_string());
        write_registry(home, &reg)?;
    }
    Ok(())
}

fn forget(home: &Path, folder: &Path) -> Result<()> {
    let _lock = crate::util::lock_file(&home.join(REGISTRY_FILE));
    let mut reg = read_registry(home);
    let k = key(folder);
    reg.clones.retain(|c| key(Path::new(c)) != k);
    write_registry(home, &reg)
}

// ---------- the new-commit check ----------

/// What the new-commit check remembers: whether to check, when it last did, and the remote's latest commit then.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckState {
    pub enabled: bool,
    /// Seconds since 1970 of the last successful check (an update counts: it fetched the latest commit).
    pub checked_at: Option<u64>,
    /// The remote's latest commit (full hash) at that time.
    pub remote_head: Option<String>,
}

impl Default for CheckState {
    fn default() -> Self {
        CheckState {
            enabled: true,
            checked_at: None,
            remote_head: None,
        }
    }
}

pub fn load_check(home: &Path) -> CheckState {
    std::fs::read(home.join(CHECK_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_check(home: &Path, state: &CheckState) -> Result<()> {
    std::fs::create_dir_all(home)?;
    crate::util::write_atomic(&home.join(CHECK_FILE), &serde_json::to_vec_pretty(state)?)
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Records the remote's latest commit as seen just now (by a check, a clone or an update).
pub fn note_remote_head(home: &Path, head: &str) -> Result<()> {
    let _lock = crate::util::lock_file(&home.join(CHECK_FILE));
    let mut state = load_check(home);
    state.remote_head = Some(head.to_owned());
    state.checked_at = Some(now_secs());
    save_check(home, &state)
}

/// Are two remote URLs the same repository? Every spelling of DiabloTools/d4data counts as one.
pub fn same_remote(a: &str, b: &str) -> bool {
    let norm = |u: &str| {
        let u = u.trim().trim_end_matches('/').to_lowercase();
        u.strip_suffix(".git").unwrap_or(&u).to_owned()
    };
    (is_d4data_remote(a) && is_d4data_remote(b)) || norm(a) == norm(b)
}

/// The remote's latest commit on `BRANCH` (full hash), from `git ls-remote`: one small request, nothing downloaded.
/// Runs in `home` (not inside any repository, so no repository's config is read), with no credential helper, and
/// gives up after 30 s.
pub fn remote_head(git: &Path, home: &Path, remote: &str) -> Result<String> {
    std::fs::create_dir_all(home)?;
    let mut cmd = command(git);
    cmd.current_dir(home)
        .env("GIT_CEILING_DIRECTORIES", home)
        .args([
            "-c",
            "credential.helper=",
            "ls-remote",
            "--heads",
            remote,
            BRANCH,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().context("couldn't start git")?;
    let mut stdout = child.stdout.take().context("no output from git")?;
    let mut stderr = child.stderr.take().context("no output from git")?;
    let out = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stdout.read_to_string(&mut s);
        s
    });
    let err = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stderr.read_to_string(&mut s);
        s
    });
    let deadline = std::time::Instant::now() + CHECK_TIMEOUT;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if std::time::Instant::now() >= deadline {
            kill_tree(&mut child);
            bail!(
                "the remote didn't answer within {} s",
                CHECK_TIMEOUT.as_secs()
            );
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let out = out.join().unwrap_or_default();
    if !status.success() {
        let msg = err.join().unwrap_or_default();
        let msg = msg.trim();
        bail!(
            "git ls-remote failed{}",
            if msg.is_empty() {
                String::new()
            } else {
                format!(": {msg}")
            }
        );
    }
    parse_ls_remote(&out).with_context(|| format!("the remote has no {BRANCH} branch"))
}

/// The hash on the `refs/heads/<BRANCH>` line of `git ls-remote` output.
fn parse_ls_remote(out: &str) -> Option<String> {
    let want = format!("refs/heads/{BRANCH}");
    out.lines().find_map(|l| {
        let (hash, name) = l.split_once('\t')?;
        let hash = hash.trim();
        (name.trim() == want && hash.len() >= 40 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
            .then(|| hash.to_lowercase())
    })
}

/// A clone the app made from `remote`, with its commit.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedClone {
    pub status: CloneStatus,
    /// Its commit, full hash.
    pub head: String,
}

/// The clones this app made whose `origin` is `remote`, with their commits. Git runs only in those folders (each is
/// checked against the list of clones the app made first); a folder someone else made is never looked at.
pub fn tracked(git: &Path, home: &Path, remote: &str) -> Vec<TrackedClone> {
    // quick_status plus two cheap git reads: `git status` would walk every file of a 21 GB clone
    clones(home)
        .iter()
        .map(|c| quick_status(home, Path::new(c)))
        .filter(|s| s.made_by_app && s.is_repo)
        .filter_map(|mut s| {
            let dir = PathBuf::from(&s.folder);
            s.remote = git_text(git, &dir, &["remote", "get-url", "origin"]);
            s.is_d4data = s.remote.as_deref().is_some_and(is_d4data_remote);
            if !s.remote.as_deref().is_some_and(|r| same_remote(r, remote)) {
                return None;
            }
            let head = git_text(git, &dir, &["rev-parse", "HEAD"])?.to_lowercase();
            Some(TrackedClone { status: s, head })
        })
        .collect()
}

/// The tracked clones whose commit isn't the remote's latest.
pub fn behind(tracked: &[TrackedClone], remote_head: &str) -> Vec<TrackedClone> {
    let remote_head = remote_head.to_lowercase();
    tracked
        .iter()
        .filter(|t| t.head != remote_head)
        .cloned()
        .collect()
}

// ---------- checks ----------

/// Is the remote URL DiabloTools/d4data (https or ssh, with or without `.git`)?
pub fn is_d4data_remote(url: &str) -> bool {
    let u = url.trim().trim_end_matches('/').to_lowercase();
    let u = u.strip_suffix(".git").unwrap_or(&u);
    u.ends_with("github.com/diablotools/d4data") || u.ends_with("github.com:diablotools/d4data")
}

/// What a folder holds, read from the disk alone (no git): enough for Home's list of clones.
pub fn quick_status(home: &Path, folder: &Path) -> CloneStatus {
    let exists = folder.is_dir();
    CloneStatus {
        folder: folder.display().to_string(),
        exists,
        is_repo: exists && folder.join(".git").exists(),
        is_d4data: false,
        made_by_app: made_by_app(home, folder),
        remote: None,
        head: None,
        version: std::fs::read_to_string(folder.join("buildVersion.txt"))
            .ok()
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty()),
        local_edits: None,
        json_folder: folder
            .join("json")
            .is_dir()
            .then(|| folder.join("json").display().to_string()),
    }
}

/// What a folder holds, as far as d4data goes. For a clone the app made, its remote, commit and local edits are read
/// by git; git never runs in any other folder (its config could name programs for git to start).
pub fn status(git: Option<&Path>, home: &Path, folder: &Path) -> CloneStatus {
    let mut s = quick_status(home, folder);
    if let (true, true, Some(git)) = (s.is_repo, s.made_by_app, git) {
        s.remote = git_text(git, folder, &["remote", "get-url", "origin"]);
        s.is_d4data = s.remote.as_deref().is_some_and(is_d4data_remote);
        s.head = git_text(git, folder, &["log", "-1", "--format=%h%x09%cI%x09%s"]).and_then(|t| {
            let mut it = t.splitn(3, '\t');
            Some(Commit {
                hash: it.next()?.to_owned(),
                date: it.next()?.to_owned(),
                subject: it.next().unwrap_or("").to_owned(),
            })
        });
        s.local_edits = git_text(
            git,
            folder,
            &["status", "--porcelain", "--untracked-files=no"],
        )
        .map(|t| t.lines().filter(|l| !l.trim().is_empty()).count());
    }
    s
}

fn is_empty_dir(path: &Path) -> bool {
    std::fs::read_dir(path).is_ok_and(|mut d| d.next().is_none())
}

/// What a folder is when it must never get a clone written into it, even one the app doesn't know about: an existing
/// git working tree (another d4data clone, say), a JSON export, or a game install. An export is the folder with `base`
/// in it, not the one around it: that one may hold the exports of several patches.
fn data_folder_kind(dir: &Path) -> Option<&'static str> {
    if dir.join(".git").exists() {
        Some("a git repository")
    } else if dir.join("base").join("meta").is_dir()
        || (dir.join("base").is_dir()
            && dir
                .file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case("json")))
    {
        Some("a JSON export")
    } else if dir.join(".build.info").is_file() {
        Some("a game install")
    } else {
        None
    }
}

/// Where a clone into `picked` would go, refusing folders that hold other things or that must stay untouched.
/// `protected` lists export folders and game installs.
pub fn clone_target(picked: &Path, protected: &[PathBuf]) -> Result<CloneTarget> {
    output_target(picked, protected, "d4data", NEEDED_BYTES)
}

/// Where the app may write new files for the user (a d4data clone, or JSON built from the install): `picked` when
/// it's new or empty, otherwise a new `sub` folder inside it. Never inside `protected` folders (export folders and
/// game installs), a git repository, a JSON export or a game install.
pub fn output_target(
    picked: &Path,
    protected: &[PathBuf],
    sub: &str,
    needed_bytes: u64,
) -> Result<CloneTarget> {
    if !picked.is_absolute() {
        bail!("pick a full folder path");
    }
    if picked
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        bail!("pick a folder without \"..\" in its path");
    }
    let target = if !picked.exists() || is_empty_dir(picked) {
        picked.to_path_buf()
    } else if picked.is_dir() {
        let inner = picked.join(sub);
        if inner.exists() && !is_empty_dir(&inner) {
            bail!(
                "{} isn't empty and already has a {sub} folder. Pick a new or empty folder.",
                picked.display()
            );
        }
        inner
    } else {
        bail!("{} is a file, not a folder", picked.display());
    };
    if let Some(p) = protected
        .iter()
        .find(|p| crate::util::path_inside(&target, p))
    {
        bail!(
            "{} is inside {}, which the app only reads (an indexed build's folder or a game install). Pick a folder elsewhere.",
            target.display(),
            p.display()
        );
    }
    // through any junction or link: where the files would really go
    let real = crate::util::resolve_existing(&target);
    if let Some((dir, kind)) = target
        .ancestors()
        .chain(real.ancestors())
        .find_map(|a| data_folder_kind(a).map(|k| (a, k)))
    {
        bail!(
            "{} is inside {}, which is {kind}. The app doesn't write into those; pick a folder elsewhere.",
            target.display(),
            dir.display()
        );
    }
    let probe = target
        .ancestors()
        .find(|a| a.exists())
        .unwrap_or(&target)
        .to_path_buf();
    Ok(CloneTarget {
        folder: target.display().to_string(),
        free_bytes: free_bytes(&probe),
        needed_bytes,
    })
}

/// Free space on the drive holding `path`.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDiskFreeSpaceExW(
            dir: *const u16,
            avail: *mut u64,
            total: *mut u64,
            free: *mut u64,
        ) -> i32;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut avail = 0u64;
    // SAFETY: `wide` is a NUL-terminated UTF-16 path that outlives the call; the two optional outputs are null,
    // which the API allows, and `avail` is a valid u64 to write.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut avail,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(avail)
}

#[cfg(not(windows))]
pub fn free_bytes(_path: &Path) -> Option<u64> {
    None
}

// ---------- clone and update ----------

/// Clones `remote` (the d4data repository; tests pass a local one) into `target`, which `clone_target` chose.
/// The folder is recorded as the app's before git starts, and removed again when the clone fails or is cancelled.
pub fn clone(
    git: &Path,
    home: &Path,
    remote: &str,
    target: &Path,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(&Progress),
) -> Result<Outcome> {
    if target.exists() && !is_empty_dir(target) {
        bail!("{} isn't empty", target.display());
    }
    let existed = target.exists();
    remember(home, target)?;
    log::info!(target: "d4data", "cloning d4data into {}", target.display());
    let target_text = target.display().to_string();
    let result = run_with_progress(
        git,
        None,
        &[
            "clone",
            "--depth",
            "1",
            "--single-branch",
            "--branch",
            BRANCH,
            "--progress",
            "--config",
            "core.autocrlf=false",
            "--config",
            "core.longpaths=true",
            remote,
            &target_text,
        ],
        cancel,
        on_progress,
    );
    if let Err(e) = result {
        // The folder is the app's own (new or empty a moment ago), so a partial clone is cleared away. Files can stay
        // locked for a moment after git ends, so try a few times; if it still fails, keep the folder registered (so
        // the app can clear it later) and say where it is.
        let mut cleared = false;
        for attempt in 0..5 {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(400));
            }
            if !target.exists() || std::fs::remove_dir_all(target).is_ok() {
                cleared = true;
                break;
            }
        }
        if !cleared {
            log::warn!(target: "d4data", "clone stopped: {e}; couldn't clear {}", target.display());
            return Err(e.context(format!(
                "the partial clone in {} couldn't be removed; delete that folder yourself",
                target.display()
            )));
        }
        if existed {
            let _ = std::fs::create_dir_all(target);
        }
        let _ = forget(home, target);
        log::warn!(target: "d4data", "clone stopped: {e}");
        return Err(e);
    }
    let status = status(Some(git), home, target);
    note_head_after_fetch(git, home, target, &status);
    log::info!(
        target: "d4data",
        "cloned d4data {} into {}",
        status.version.as_deref().unwrap_or("?"),
        target.display()
    );
    Ok(Outcome {
        status,
        up_to_date: false,
        before: None,
    })
}

/// After a clone or update of DiabloTools/d4data, its commit is the remote's latest: the new-commit check can count
/// that as a check (so a copy just updated isn't reported behind against an older answer).
fn note_head_after_fetch(git: &Path, home: &Path, folder: &Path, status: &CloneStatus) {
    if !status.is_d4data {
        return;
    }
    if let Some(head) = git_text(git, folder, &["rev-parse", "HEAD"])
        && let Err(e) = note_remote_head(home, &head.to_lowercase())
    {
        log::warn!(target: "d4data", "couldn't note the latest d4data commit: {e}");
    }
}

/// Brings a clone the app made up to the latest commit: fetch it alone, check it out, drop the old objects.
pub fn update(
    git: &Path,
    home: &Path,
    folder: &Path,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(&Progress),
) -> Result<Outcome> {
    if !made_by_app(home, folder) {
        bail!(
            "{} wasn't made by Horadric Codex, so the app won't change it. Update it with git yourself.",
            folder.display()
        );
    }
    let before = status(Some(git), home, folder);
    if !before.is_repo {
        bail!("{} isn't a git clone any more", folder.display());
    }
    match before.local_edits {
        None => bail!("couldn't read the clone's state with git"),
        Some(n) if n > 0 => bail!(
            "{n} file{} in {} {} local edits; stopping so nothing is overwritten. Run \"git status\" there to see them.",
            if n == 1 { "" } else { "s" },
            folder.display(),
            if n == 1 { "has" } else { "have" }
        ),
        Some(_) => {}
    }
    let old = git_text(git, folder, &["rev-parse", "HEAD"]);
    on_progress(&Progress {
        phase: "Checking for a new commit".into(),
        ..Progress::default()
    });
    run_with_progress(
        git,
        Some(folder),
        &["fetch", "--depth", "1", "--progress", "origin", BRANCH],
        cancel,
        on_progress,
    )?;
    let new = git_text(git, folder, &["rev-parse", "FETCH_HEAD"]);
    if new.is_some() && new == old {
        log::info!(target: "d4data", "d4data in {} is up to date", folder.display());
        let now = status(Some(git), home, folder);
        note_head_after_fetch(git, home, folder, &now);
        return Ok(Outcome {
            status: now,
            up_to_date: true,
            before: before.head.map(|h| h.hash),
        });
    }
    run_with_progress(
        git,
        Some(folder),
        &[
            "-c",
            "core.longpaths=true",
            "checkout",
            "--progress",
            "--force",
            "-B",
            BRANCH,
            "FETCH_HEAD",
        ],
        cancel,
        on_progress,
    )?;
    on_progress(&Progress {
        phase: "Freeing the old commit's space".into(),
        ..Progress::default()
    });
    // Not cancellable: both are quick next to the download and leave the clone consistent either way.
    let never = AtomicBool::new(false);
    run_with_progress(
        git,
        Some(folder),
        &["reflog", "expire", "--expire=now", "--all"],
        &never,
        on_progress,
    )?;
    run_with_progress(
        git,
        Some(folder),
        &["gc", "--prune=now", "--quiet"],
        &never,
        on_progress,
    )?;
    let after = status(Some(git), home, folder);
    note_head_after_fetch(git, home, folder, &after);
    log::info!(
        target: "d4data",
        "updated d4data in {} to {}",
        folder.display(),
        after.version.as_deref().unwrap_or("?")
    );
    Ok(Outcome {
        status: after,
        up_to_date: false,
        before: before.head.map(|h| h.hash),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Cancel ends the whole tree at once: the inner `cmd` (a grandchild that holds stderr, like git's helpers) never
    /// gets to write its marker, and the call doesn't wait for it.
    #[cfg(windows)]
    #[test]
    fn cancel_ends_grandchildren_too() {
        let tmp = tempfile::tempdir().unwrap();
        let marker = tmp.path().join("marker.txt");
        let script = tmp.path().join("inner.cmd");
        std::fs::write(
            &script,
            "@ping -n 4 127.0.0.1 >nul\r\n@echo done>marker.txt\r\n",
        )
        .unwrap();
        let mut cmd = Command::new("cmd");
        cmd.args(["/c", "cmd", "/c"])
            .arg(&script)
            .current_dir(tmp.path())
            .stdin(Stdio::null());
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            flag.store(true, Ordering::Relaxed);
        });
        let started = std::time::Instant::now();
        let result = run_streaming(cmd, &cancel, &mut |_| {});
        assert!(result.is_err_and(|e| e.to_string() == "cancelled"));
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "took {:?}",
            started.elapsed()
        );
        std::thread::sleep(Duration::from_secs(5));
        assert!(!marker.exists(), "the grandchild kept running");
    }

    #[test]
    fn progress_lines() {
        assert_eq!(
            parse_progress("Receiving objects:  45% (123/456), 1.20 GiB | 10.00 MiB/s"),
            Some(Progress {
                phase: "Receiving objects".into(),
                percent: Some(45.0),
                done: Some(123),
                total: Some(456),
                received: Some("1.20 GiB".into()),
                rate: Some("10.00 MiB/s".into()),
            })
        );
        let p = parse_progress("remote: Counting objects: 100% (12/12), done.").unwrap();
        assert_eq!(
            (p.phase.as_str(), p.percent, p.total, p.received),
            ("Counting objects", Some(100.0), Some(12), None)
        );
        let p = parse_progress("Updating files:  30% (263000/877000)").unwrap();
        assert_eq!((p.phase.as_str(), p.done), ("Updating files", Some(263000)));
        assert_eq!(parse_progress("Cloning into 'd4data'..."), None);
    }

    #[test]
    fn remotes_and_targets() {
        assert!(is_d4data_remote(
            "https://github.com/DiabloTools/d4data.git"
        ));
        assert!(is_d4data_remote("git@github.com:DiabloTools/d4data"));
        assert!(!is_d4data_remote(
            "https://github.com/someone/d4data-fork.git"
        ));

        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        // a new folder is used as it is
        let t = clone_target(&root.join("new"), &[]).unwrap();
        assert_eq!(PathBuf::from(&t.folder), root.join("new"));
        // a folder with things in it gets a d4data folder inside
        std::fs::create_dir_all(root.join("busy")).unwrap();
        std::fs::write(root.join("busy/x.txt"), "x").unwrap();
        let t = clone_target(&root.join("busy"), &[]).unwrap();
        assert_eq!(PathBuf::from(&t.folder), root.join("busy").join("d4data"));
        std::fs::create_dir_all(root.join("busy/d4data")).unwrap();
        std::fs::write(root.join("busy/d4data/y.txt"), "y").unwrap();
        assert!(clone_target(&root.join("busy"), &[]).is_err());
        // never inside an export folder or an install
        let err = clone_target(&root.join("exports/new"), &[root.join("Exports")]).unwrap_err();
        assert!(err.to_string().contains("only reads"), "{err}");
        assert!(clone_target(&root.join("exports-2"), &[root.join("exports")]).is_ok());
        assert!(clone_target(Path::new("relative"), &[]).is_err());
        // nor inside a git repository, an export or an install the app doesn't know about
        for (folder, marker, kind) in [
            ("repo", ".git", "a git repository"),
            ("export/json", "base", "a JSON export"),
            ("bare-export", "base/meta", "a JSON export"),
        ] {
            std::fs::create_dir_all(root.join(folder).join(marker)).unwrap();
            let err = clone_target(&root.join(folder), &[]).unwrap_err();
            assert!(err.to_string().contains(kind), "{err}");
            let err = clone_target(&root.join(folder).join("deeper/new"), &[]).unwrap_err();
            assert!(err.to_string().contains(kind), "{err}");
        }
        // the folder around exports is fine: the next patch can go beside the ones already there
        let patches = root.join("patches");
        std::fs::create_dir_all(patches.join("json/base/meta")).unwrap();
        std::fs::create_dir_all(patches.join("json_old/base/meta")).unwrap();
        std::fs::create_dir_all(patches.join("json_new")).unwrap();
        let builds = [patches.join("json"), patches.join("json_old")];
        let t = output_target(&patches.join("json_new"), &builds, "export-1", 0).unwrap();
        assert_eq!(PathBuf::from(&t.folder), patches.join("json_new"));
        let t = output_target(&patches, &builds, "export-1", 0).unwrap();
        assert_eq!(PathBuf::from(&t.folder), patches.join("export-1"));
        for b in &builds {
            assert!(output_target(b, &builds, "export-1", 0).is_err());
            assert!(output_target(&b.join("new"), &builds, "export-1", 0).is_err());
        }
        std::fs::create_dir_all(root.join("install")).unwrap();
        std::fs::write(root.join("install/.build.info"), "x").unwrap();
        let err = clone_target(&root.join("install"), &[]).unwrap_err();
        assert!(err.to_string().contains("a game install"), "{err}");

        // ".." is refused outright, and other spellings of a protected folder are caught
        std::fs::create_dir_all(root.join("exports")).unwrap();
        assert!(clone_target(&root.join("other/../exports/new"), &[]).is_err());
        let spelled = PathBuf::from(format!("{}\\EXPORTS\\.\\new", root.display()));
        assert!(clone_target(&spelled, &[root.join("exports")]).is_err());
    }

    /// A junction pointing into a protected folder is followed: the clone would really land inside it.
    #[cfg(windows)]
    #[test]
    fn junctions_into_protected_folders_are_refused() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::create_dir_all(root.join("export")).unwrap();
        let made = Command::new("cmd")
            .arg("/c")
            .arg("mklink")
            .arg("/J")
            .arg(root.join("link"))
            .arg(root.join("export"))
            .output()
            .unwrap();
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
        let err = clone_target(&root.join("link").join("new"), &[root.join("export")]).unwrap_err();
        assert!(err.to_string().contains("only reads"), "{err}");
        // and one into a git repository the app doesn't know about
        std::fs::create_dir_all(root.join("repo/.git")).unwrap();
        let made = Command::new("cmd")
            .arg("/c")
            .arg("mklink")
            .arg("/J")
            .arg(root.join("repo-link"))
            .arg(root.join("repo"))
            .output()
            .unwrap();
        assert!(made.status.success());
        let err = clone_target(&root.join("repo-link").join("new"), &[]).unwrap_err();
        assert!(err.to_string().contains("a git repository"), "{err}");
    }

    #[test]
    fn reads_ls_remote_and_compares_remotes() {
        let h = "0123456789abcdef0123456789abcdef01234567";
        let out = format!(
            "{h}\trefs/heads/master\nffffffffffffffffffffffffffffffffffffffff\trefs/heads/other\n"
        );
        assert_eq!(parse_ls_remote(&out).as_deref(), Some(h));
        assert_eq!(parse_ls_remote("nonsense\trefs/heads/master\n"), None);
        assert_eq!(parse_ls_remote(""), None);
        assert!(same_remote(REMOTE, "git@github.com:DiabloTools/d4data"));
        assert!(same_remote("file:///C:/x/src", "file:///c:/x/src/"));
        assert!(!same_remote(
            REMOTE,
            "https://github.com/someone/d4data.git"
        ));
        assert!(!same_remote("file:///C:/x/src", REMOTE));
    }

    #[test]
    fn check_state_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        assert_eq!(load_check(home), CheckState::default());
        assert!(load_check(home).enabled);
        note_remote_head(home, "abc").unwrap();
        let s = load_check(home);
        assert_eq!(s.remote_head.as_deref(), Some("abc"));
        assert!(s.enabled && s.checked_at.is_some());
        save_check(
            home,
            &CheckState {
                enabled: false,
                ..s.clone()
            },
        )
        .unwrap();
        assert!(!load_check(home).enabled);
    }

    #[test]
    fn registry_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let a = home.join("Clone A");
        assert!(!made_by_app(home, &a));
        remember(home, &a).unwrap();
        remember(home, &a).unwrap();
        assert!(made_by_app(home, &home.join("clone a")));
        assert_eq!(clones(home).len(), 1);
        forget(home, &a).unwrap();
        assert!(!made_by_app(home, &a));
    }
}
