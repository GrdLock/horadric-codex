//! Saved recipes (and methods made with "Build your own") and finished runs, so nobody repeats a run that was
//! ruled out. Kept in `<home>/cipher/` (results can hold game text, so never in the repo); recipes and runs export
//! and import as one file.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

use super::{Recipe, ResultRow, RunOutcome};

pub const DIR: &str = "cipher";
pub const FORMAT: &str = "horadric-codex-cipher/1";
const RECIPES: &str = "recipes.json";
const RUNS: &str = "runs";
/// Rows kept with a saved run.
const KEEP_ROWS: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRecipe {
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// A method made with Build your own: shown as a card of its own.
    #[serde(default)]
    pub custom: bool,
    pub recipe: Recipe,
    #[serde(default)]
    pub created: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    RuledOut,
    WorthALook,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub created: i64,
    /// The recipe as one plain sentence (written by the page).
    pub sentence: String,
    pub recipe: Recipe,
    pub versions: u64,
    pub done: u64,
    pub finished: bool,
    pub elapsed_ms: u64,
    pub verdict: Verdict,
    pub best: f64,
    pub control_max: f64,
    #[serde(default)]
    pub rows: Vec<ResultRow>,
}

impl RunRecord {
    /// A record of a finished run: worth a look when its best reading beats the control.
    pub fn from_outcome(sentence: String, recipe: Recipe, out: &RunOutcome) -> RunRecord {
        let best = out.rows.first().map_or(0.0, |r| r.score);
        let beats = out
            .rows
            .first()
            .and_then(|r| r.beats_control)
            .unwrap_or(best >= 60.0);
        RunRecord {
            id: String::new(),
            created: 0,
            sentence,
            recipe,
            versions: out.versions,
            done: out.done,
            finished: out.finished,
            elapsed_ms: out.elapsed_ms,
            verdict: if beats {
                Verdict::WorthALook
            } else {
                Verdict::RuledOut
            },
            best,
            control_max: out.control.max,
            rows: out.rows.iter().take(KEEP_ROWS).cloned().collect(),
        }
    }
}

fn dir(home: &Path) -> PathBuf {
    home.join(DIR)
}

fn now() -> std::time::Duration {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
}

fn new_id(prefix: &str) -> String {
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{prefix}-{:x}{:03x}", now().as_millis(), n & 0xfff)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

pub fn recipes(home: &Path) -> Result<Vec<SavedRecipe>> {
    match std::fs::read_to_string(dir(home).join(RECIPES)) {
        Ok(t) => Ok(serde_json::from_str(&t).context("couldn't read the saved cipher recipes")?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.into()),
    }
}

fn write_recipes(home: &Path, all: &[SavedRecipe]) -> Result<()> {
    std::fs::create_dir_all(dir(home))?;
    crate::util::write_atomic(
        &dir(home).join(RECIPES),
        serde_json::to_string_pretty(all)?.as_bytes(),
    )
}

/// Saves a recipe (a new one when its id is empty, otherwise replacing the one with that id).
pub fn save_recipe(home: &Path, mut r: SavedRecipe) -> Result<SavedRecipe> {
    if r.name.trim().is_empty() {
        bail!("a recipe needs a name");
    }
    let mut all = recipes(home)?;
    if r.id.is_empty() {
        r.id = new_id("recipe");
        r.created = now().as_secs() as i64;
        all.push(r.clone());
    } else if let Some(x) = all.iter_mut().find(|x| x.id == r.id) {
        r.created = x.created;
        *x = r.clone();
    } else {
        all.push(r.clone());
    }
    write_recipes(home, &all)?;
    Ok(r)
}

pub fn remove_recipe(home: &Path, id: &str) -> Result<()> {
    let mut all = recipes(home)?;
    all.retain(|r| r.id != id);
    write_recipes(home, &all)
}

/// Every saved run, newest first.
pub fn runs(home: &Path) -> Result<Vec<RunRecord>> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir(home).join(RUNS)) else {
        return Ok(out);
    };
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        match std::fs::read_to_string(&p)
            .map_err(anyhow::Error::from)
            .and_then(|t| Ok(serde_json::from_str::<RunRecord>(&t)?))
        {
            Ok(r) => out.push(r),
            Err(err) => log::warn!(target: "doc", "skipped cipher run {}: {err:#}", p.display()),
        }
    }
    out.sort_by(|a, b| b.created.cmp(&a.created).then_with(|| b.id.cmp(&a.id)));
    Ok(out)
}

pub fn save_run(home: &Path, mut r: RunRecord) -> Result<RunRecord> {
    if r.id.is_empty() {
        r.id = new_id("run");
    }
    if !valid_id(&r.id) {
        bail!("not a run id: {}", r.id);
    }
    if r.created == 0 {
        r.created = now().as_secs() as i64;
    }
    let d = dir(home).join(RUNS);
    std::fs::create_dir_all(&d)?;
    crate::util::write_atomic(
        &d.join(format!("{}.json", r.id)),
        serde_json::to_string(&r)?.as_bytes(),
    )?;
    Ok(r)
}

pub fn set_verdict(home: &Path, id: &str, verdict: Verdict) -> Result<RunRecord> {
    let mut r = runs(home)?
        .into_iter()
        .find(|r| r.id == id)
        .with_context(|| format!("no saved run {id}"))?;
    r.verdict = verdict;
    save_run(home, r)
}

pub fn remove_run(home: &Path, id: &str) -> Result<()> {
    if !valid_id(id) {
        bail!("not a run id: {id}");
    }
    match std::fs::remove_file(dir(home).join(RUNS).join(format!("{id}.json"))) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bundle {
    pub format: String,
    #[serde(default)]
    pub recipes: Vec<SavedRecipe>,
    #[serde(default)]
    pub runs: Vec<RunRecord>,
}

/// Every recipe and run as one file.
pub fn export(home: &Path) -> Result<String> {
    Ok(serde_json::to_string_pretty(&Bundle {
        format: FORMAT.into(),
        recipes: recipes(home)?,
        runs: runs(home)?,
    })?)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub recipes: usize,
    pub runs: usize,
}

/// Adds the recipes and runs of an exported file (runs already here, by id, are skipped).
pub fn import(home: &Path, text: &str) -> Result<Imported> {
    let b: Bundle = serde_json::from_str(text).context("this isn't a cipher bench file")?;
    if !b.format.starts_with("horadric-codex-cipher/") {
        bail!("this isn't a cipher bench file ({})", b.format);
    }
    let have: std::collections::HashSet<String> = runs(home)?.into_iter().map(|r| r.id).collect();
    let mut n_runs = 0;
    for mut r in b.runs {
        if have.contains(&r.id) {
            continue;
        }
        if !valid_id(&r.id) {
            r.id = String::new();
        }
        save_run(home, r)?;
        n_runs += 1;
    }
    let mut n_recipes = 0;
    for mut r in b.recipes {
        r.id = String::new();
        save_recipe(home, r)?;
        n_recipes += 1;
    }
    Ok(Imported {
        recipes: n_recipes,
        runs: n_runs,
    })
}
