//! Cloning and updating with Git for Windows against a local, invented repository (no network). Skipped when git
//! isn't installed.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

use codex_core::d4data;

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
        .expect("git runs");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn commit_version(src: &Path, version: &str) {
    std::fs::write(src.join("buildVersion.txt"), version).unwrap();
    let meta = src.join("json/base/meta/Test");
    std::fs::create_dir_all(&meta).unwrap();
    std::fs::write(
        meta.join("Test_Item.itm.json"),
        format!("{{\"__synthetic__\": true, \"version\": \"{version}\"}}\n"),
    )
    .unwrap();
    git(src, &["add", "-A"]);
    git(
        src,
        &["commit", "-q", "-m", &format!("Rebuilt JSON {version}")],
    );
}

fn rev(dir: &Path, what: &str) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["rev-parse", what])
        .output()
        .expect("git runs");
    String::from_utf8_lossy(&out.stdout).trim().to_lowercase()
}

fn file_url(path: &Path) -> String {
    format!("file:///{}", path.display().to_string().replace('\\', "/"))
}

/// A shell script (Git for Windows runs hooks with its own sh) that leaves `marker` behind when git runs it.
fn tattle_script(dir: &Path, name: &str, marker: &Path) -> PathBuf {
    let script = dir.join(name);
    let marker = marker.display().to_string().replace('\\', "/");
    std::fs::write(
        &script,
        format!("#!/bin/sh\necho ran > \"{marker}\"\nexit 1\n"),
    )
    .unwrap();
    script
}

#[test]
fn clone_update_and_refusals() {
    let Some(info) = d4data::find_git() else {
        eprintln!("git not found; skipping");
        return;
    };
    let git_path = PathBuf::from(&info.path);
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let src = tmp.path().join("src");
    std::fs::create_dir_all(&src).unwrap();
    git(&src, &["init", "-q", "-b", d4data::BRANCH]);
    commit_version(&src, "9.9.9.1");

    // cancelled before it starts: the folder is cleared away and forgotten
    let target = tmp.path().join("clone");
    let cancelled = AtomicBool::new(true);
    let err = d4data::clone(
        &git_path,
        &home,
        &file_url(&src),
        &target,
        &cancelled,
        &mut |_| {},
    )
    .unwrap_err();
    assert!(err.to_string().contains("cancelled"), "{err}");
    assert!(!target.exists());
    assert!(!d4data::made_by_app(&home, &target));

    let go = AtomicBool::new(false);
    let mut phases = Vec::new();
    let done = d4data::clone(&git_path, &home, &file_url(&src), &target, &go, &mut |p| {
        phases.push(p.phase.clone())
    })
    .unwrap();
    assert_eq!(done.status.version.as_deref(), Some("9.9.9.1"));
    assert!(done.status.made_by_app && done.status.is_repo && !done.status.is_d4data);
    assert_eq!(done.status.local_edits, Some(0));
    assert_eq!(
        done.status.head.as_ref().map(|h| h.subject.as_str()),
        Some("Rebuilt JSON 9.9.9.1")
    );
    assert_eq!(
        done.status.json_folder.as_deref().map(PathBuf::from),
        Some(target.join("json"))
    );
    assert!(phases.iter().any(|p| p.contains("objects")), "{phases:?}");
    // a second clone into the same folder is refused
    assert!(d4data::clone(&git_path, &home, &file_url(&src), &target, &go, &mut |_| {}).is_err());

    // nothing new
    let same = d4data::update(&git_path, &home, &target, &go, &mut |_| {}).unwrap();
    assert!(same.up_to_date);

    // the new-commit check: the remote's latest commit, and the app's clones of that remote
    let remote = file_url(&src);
    let latest = d4data::remote_head(&git_path, &home, &remote).unwrap();
    assert_eq!(latest, rev(&src, "HEAD"));
    let tracked = d4data::tracked(&git_path, &home, &remote);
    assert_eq!(tracked.len(), 1);
    assert_eq!(PathBuf::from(&tracked[0].status.folder), target);
    assert!(d4data::behind(&tracked, &latest).is_empty());
    // clones of another remote aren't counted, and a remote that isn't there is an error, not a hang
    assert!(d4data::tracked(&git_path, &home, d4data::REMOTE).is_empty());
    assert!(d4data::remote_head(&git_path, &home, &file_url(&tmp.path().join("nowhere"))).is_err());

    // the clone's own hooks and fsmonitor never run: a checkout hook and an fsmonitor command in the clone's config
    // would leave markers behind
    let hook_marker = tmp.path().join("hook-ran.txt");
    let monitor_marker = tmp.path().join("fsmonitor-ran.txt");
    tattle_script(&target.join(".git/hooks"), "post-checkout", &hook_marker);
    let monitor = tattle_script(tmp.path(), "monitor.sh", &monitor_marker);
    git(
        &target,
        &[
            "config",
            "core.fsmonitor",
            &monitor.display().to_string().replace('\\', "/"),
        ],
    );

    // a new commit upstream: the check sees the clone is behind, without changing it
    commit_version(&src, "9.9.9.2");
    let latest = d4data::remote_head(&git_path, &home, &remote).unwrap();
    let behind = d4data::behind(&d4data::tracked(&git_path, &home, &remote), &latest);
    assert_eq!(behind.len(), 1);
    assert_eq!(behind[0].status.version.as_deref(), Some("9.9.9.1"));
    let newer = d4data::update(&git_path, &home, &target, &go, &mut |_| {}).unwrap();
    assert!(!newer.up_to_date);
    assert_eq!(newer.status.version.as_deref(), Some("9.9.9.2"));
    let item =
        std::fs::read_to_string(target.join("json/base/meta/Test/Test_Item.itm.json")).unwrap();
    assert!(item.contains("9.9.9.2"));
    let depth = Command::new("git")
        .arg("-C")
        .arg(&target)
        .args(["rev-list", "--count", "HEAD"])
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&depth.stdout).trim(),
        "1",
        "the clone keeps one commit"
    );
    assert!(!hook_marker.exists(), "the clone's post-checkout hook ran");
    assert!(!monitor_marker.exists(), "the clone's fsmonitor ran");

    // local edits stop an update
    std::fs::write(target.join("buildVersion.txt"), "edited").unwrap();
    let err = d4data::update(&git_path, &home, &target, &go, &mut |_| {}).unwrap_err();
    assert!(err.to_string().contains("local edits"), "{err}");
    assert_eq!(
        std::fs::read_to_string(target.join("buildVersion.txt")).unwrap(),
        "edited"
    );

    // a clone the app didn't make is never changed
    let theirs = tmp.path().join("theirs");
    git(tmp.path(), &["clone", "-q", &file_url(&src), "theirs"]);
    let err = d4data::update(&git_path, &home, &theirs, &go, &mut |_| {}).unwrap_err();
    assert!(
        err.to_string().contains("wasn't made by Horadric Codex"),
        "{err}"
    );
    // ... and git never even runs in it (its config could name commands to run): no remote is read, and an
    // fsmonitor command in its config stays silent
    let theirs_marker = tmp.path().join("theirs-ran.txt");
    let theirs_monitor = tattle_script(tmp.path(), "theirs.sh", &theirs_marker);
    git(
        &theirs,
        &[
            "config",
            "core.fsmonitor",
            &theirs_monitor.display().to_string().replace('\\', "/"),
        ],
    );
    let s = d4data::status(Some(&git_path), &home, &theirs);
    assert!(!s.made_by_app && s.is_repo);
    // the new-commit check never counts it either, though its origin is the same remote
    assert!(
        d4data::tracked(&git_path, &home, &remote)
            .iter()
            .all(|t| Path::new(&t.status.folder) != theirs)
    );
    assert!(s.remote.is_none() && s.local_edits.is_none());
    let err = d4data::update(&git_path, &home, &theirs, &go, &mut |_| {}).unwrap_err();
    assert!(
        err.to_string().contains("wasn't made by Horadric Codex"),
        "{err}"
    );
    assert!(
        !theirs_marker.exists(),
        "git ran in a folder the app didn't make"
    );

    // Home's list reads the registered clones without git
    let quick = d4data::quick_status(&home, &target);
    assert!(quick.made_by_app && quick.is_repo && quick.local_edits.is_none());
    assert_eq!(quick.version.as_deref(), Some("edited"));
}
