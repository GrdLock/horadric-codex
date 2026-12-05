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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_are_named_by_full_path() {
        let p = system32("tasklist.exe");
        assert!(p.is_absolute(), "{}", p.display());
        assert!(p.ends_with("System32\tasklist.exe") || p.ends_with("System32/tasklist.exe"));
    }
}
