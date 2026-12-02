//! Where the app keeps its own files (indexes, caches, notebooks).
//!
//! Nothing is ever written next to the game data or inside the repository.
//! The default is `%LOCALAPPDATA%\HoradricCodex`; the `HORADRIC_CODEX_HOME`
//! environment variable overrides it (used by tests and the CLI).

use std::path::PathBuf;

/// Environment variable that overrides the app data folder.
pub const HOME_ENV: &str = "HORADRIC_CODEX_HOME";

/// Root folder for everything the app writes, or `None` if it can't be determined.
pub fn app_data_dir() -> Option<PathBuf> {
    resolve(
        std::env::var_os(HOME_ENV).map(PathBuf::from),
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
    )
}

/// Folder holding one subfolder per indexed build.
pub fn builds_dir() -> Option<PathBuf> {
    app_data_dir().map(|dir| dir.join("builds"))
}

fn resolve(override_dir: Option<PathBuf>, local_app_data: Option<PathBuf>) -> Option<PathBuf> {
    override_dir
        .filter(|dir| !dir.as_os_str().is_empty())
        .or_else(|| local_app_data.map(|dir| dir.join("HoradricCodex")))
}

#[cfg(test)]
mod tests {
    use super::resolve;
    use std::path::PathBuf;

    #[test]
    fn override_wins() {
        let got = resolve(
            Some(PathBuf::from(r"E:\hc")),
            Some(PathBuf::from(r"C:\Users\u\AppData\Local")),
        );
        assert_eq!(got, Some(PathBuf::from(r"E:\hc")));
    }

    #[test]
    fn defaults_to_local_app_data() {
        let got = resolve(None, Some(PathBuf::from(r"C:\Users\u\AppData\Local")));
        assert_eq!(
            got,
            Some(PathBuf::from(r"C:\Users\u\AppData\Local").join("HoradricCodex"))
        );
    }

    #[test]
    fn empty_override_is_ignored() {
        let got = resolve(Some(PathBuf::new()), Some(PathBuf::from(r"C:\L")));
        assert_eq!(got, Some(PathBuf::from(r"C:\L").join("HoradricCodex")));
    }

    #[test]
    fn nothing_known() {
        assert_eq!(resolve(None, None), None);
    }
}
