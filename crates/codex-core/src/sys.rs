//! Starting Windows programs safely: always by full path (a bare name is also looked up in the app's own folder, so a
//! portable copy could run a program planted next to it) and with no console window.

use std::ffi::OsStr;
use std::path::PathBuf;
use std::process::Command;

/// `%SystemRoot%`, or `C:\Windows` when it isn't set.
pub fn windows_dir() -> PathBuf {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
}

/// A program in `%SystemRoot%\System32` (tasklist.exe, taskkill.exe, curl.exe, …).
pub fn system32(exe: &str) -> PathBuf {
    windows_dir().join("System32").join(exe)
}

/// Keeps a console program from opening a window.
pub fn no_window(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// A command for `program` (a full path) that opens no window.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    let mut c = Command::new(program);
    no_window(&mut c);
    c
}

/// Opens a web address in the user's default browser through Windows' own `explorer.exe` (the app makes no request).
pub fn open_url(url: &str) -> std::io::Result<()> {
    command(windows_dir().join("explorer.exe"))
        .arg(url)
        .spawn()
        .map(drop)
}

/// Ends process `root` and everything it started, at once. Walks Windows' process list (a parent's children, their
/// children, …) and ends each one top-down, so a parent can't start more after its children were listed; a few rounds
/// catch processes started meanwhile. A process counts as a child only if it started after its parent, so a recycled
/// process id never leads to an unrelated program. Returns false when the process list can't be read (the caller falls
/// back to `taskkill`). Does what `taskkill /T /F` does without starting it, which takes 2–3 s on a busy PC.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn terminate_tree(root: u32) -> bool {
    use std::ffi::c_void;
    type Handle = *mut c_void;
    const TH32CS_SNAPPROCESS: u32 = 0x2;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const INVALID: Handle = -1isize as Handle;

    #[repr(C)]
    struct ProcessEntry {
        size: u32,
        usage: u32,
        pid: u32,
        default_heap: usize,
        module: u32,
        threads: u32,
        parent: u32,
        priority: i32,
        flags: u32,
        exe: [u16; 260],
    }
    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> Handle;
        fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
        fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn GetProcessTimes(
            process: Handle,
            created: *mut FileTime,
            exited: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn TerminateProcess(process: Handle, code: u32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    /// Opens `pid` and reads when it started, then ends it only if `keep(start)` says so; returns the start time
    /// of a process it ended. None when it can't be opened (already gone, or not ours) or wasn't ended.
    fn end_if(pid: u32, keep: impl Fn(u64) -> bool) -> Option<u64> {
        // SAFETY: OpenProcess takes plain values; a null result is checked before use.
        let h = unsafe {
            OpenProcess(
                PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            )
        };
        if h.is_null() {
            return None;
        }
        let (mut c, mut e, mut k, mut u) = Default::default();
        // SAFETY: `h` is a valid process handle; the four outputs are valid FILETIMEs to write.
        let ok = unsafe { GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) } != 0;
        let created: FileTime = c;
        let start = (u64::from(created.high) << 32) | u64::from(created.low);
        let end = ok && keep(start);
        // SAFETY: `h` is a valid process handle opened with PROCESS_TERMINATE, closed once here.
        unsafe {
            if end {
                TerminateProcess(h, 1);
            }
            CloseHandle(h);
        }
        end.then_some(start)
    }

    /// Every (pid, parent) running now; None when the list can't be read.
    fn processes() -> Option<Vec<(u32, u32)>> {
        // SAFETY: plain values in; INVALID_HANDLE_VALUE is checked before use.
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap == INVALID {
            return None;
        }
        // SAFETY: an all-zero PROCESSENTRY32W is valid; `size` is set as the API requires.
        let mut entry: ProcessEntry = unsafe { std::mem::zeroed() };
        entry.size = std::mem::size_of::<ProcessEntry>() as u32;
        let mut out = Vec::new();
        // SAFETY: `snap` is a valid snapshot handle and `entry` a sized PROCESSENTRY32W; closed once below.
        unsafe {
            let mut more = Process32FirstW(snap, &mut entry) != 0;
            while more {
                out.push((entry.pid, entry.parent));
                more = Process32NextW(snap, &mut entry) != 0;
            }
            CloseHandle(snap);
        }
        Some(out)
    }

    // (pid, start time) of every process ended so far; the root first
    let mut ended: Vec<(u32, u64)> = Vec::new();
    if let Some(t) = end_if(root, |_| true) {
        ended.push((root, t));
    }
    if ended.is_empty() {
        // the root couldn't be opened (already gone, or no access): leave it to taskkill
        return false;
    }
    for _ in 0..8 {
        let Some(list) = processes() else {
            return false;
        };
        let mut found = false;
        for (pid, parent) in list {
            if ended.iter().any(|&(p, _)| p == pid) {
                continue;
            }
            let Some(&(_, parent_start)) = ended.iter().find(|&&(p, _)| p == parent) else {
                continue;
            };
            if let Some(start) = end_if(pid, |start| start >= parent_start) {
                ended.push((pid, start));
                found = true;
            }
        }
        if !found {
            break;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_are_named_by_full_path() {
        let p = system32("tasklist.exe");
        assert!(p.is_absolute(), "{}", p.display());
        assert!(p.ends_with("System32\tasklist.exe") || p.ends_with("System32/tasklist.exe"));
    }

    /// Ending one tree ends it at once, and leaves a process outside it alone.
    #[cfg(windows)]
    #[test]
    fn terminate_tree_ends_only_that_tree() {
        use std::process::Stdio;
        use std::time::{Duration, Instant};
        let ping = || {
            command("cmd")
                .args(["/c", "ping", "-n", "30", "127.0.0.1"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .spawn()
                .unwrap()
        };
        let mut tree = ping();
        let mut other = ping();
        std::thread::sleep(Duration::from_millis(500));
        let started = Instant::now();
        assert!(terminate_tree(tree.id()));
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "took {:?}",
            started.elapsed()
        );
        assert!(tree.wait().is_ok());
        assert!(
            other.try_wait().unwrap().is_none(),
            "the other process was ended too"
        );
        let id = other.id();
        assert!(terminate_tree(id));
        assert!(other.wait().is_ok());
        // once its last handle is closed the process is gone: nothing to end, so the caller falls back to taskkill
        drop(other);
        assert!(!terminate_tree(id));
    }
}
