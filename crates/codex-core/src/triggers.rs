//! Trigger census: every quest callback in a build by the event it waits for, with its parameter (the filters
//! that name a message, actor, item, marker…), its quest, phase and condition. Optionally only the callbacks
//! that are new or changed since another build. All Quest files are read once per build (in parallel) into
//! light rows kept in memory; only the listed page is rendered in full, re-reading just its quest files.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use anyhow::Result;
use rayon::prelude::*;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;

use crate::doc::Link;
use crate::entity::{self, Target};
use crate::enums::EnumTable;
use crate::logic::{self, Ctx, Part};
use crate::schema;
use crate::source::Source;

/// Quest files larger than this are skipped (none comes close).
const MAX_QUEST_BYTES: i64 = 32 << 20;

/// Filters that say nothing about what is listened for.
const GENERIC: &[&str] = &[
    "ScriptEventParamAllowAny",
    "ScriptEventParamSelf",
    "ScriptEventParamPlayer",
    "ScriptEventParamPlayerAlly",
    "ScriptEventParamOwnerParty",
    "ScriptEventParamSpawnerParentSelf",
    "ScriptEventParamLinkedMarkerAny",
];

/// One callback, as kept for every quest of a build.
#[derive(Debug, Clone)]
struct Raw {
    quest: i64,
    quest_name: Arc<str>,
    relpath: Arc<str>,
    phase: i64,
    set: i64,
    callback: i64,
    /// Indexes into arQuestPhases / arCallbackSets / arCallbacks, to find it again.
    at: (usize, usize, usize),
    event: i64,
    /// The filters that name something, as plain text ("EVENT_TEST_SIGNAL", "actor NPC_X").
    param: String,
    condition: Option<String>,
    /// xxh3 of the callback without its type hashes: equal means unchanged.
    sig: u64,
}

#[derive(Debug, Clone, Default)]
pub struct TriggerQuery {
    /// Event type numbers (empty: all).
    pub events: Vec<i64>,
    /// Part of the parameter text or the condition's name (case-insensitive).
    pub param: Option<String>,
    /// Part of the quest name, or its SNO.
    pub quest: Option<String>,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventCount {
    pub value: i64,
    pub name: Option<String>,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerRow {
    pub quest: Target,
    pub phase: i64,
    /// `Phase<UID>Description`.
    pub phase_text: Option<String>,
    pub set: i64,
    pub callback: i64,
    /// The event (an enum part).
    pub event: Part,
    pub event_value: i64,
    pub needed: i64,
    pub param: String,
    /// Every filter as a sentence fragment.
    pub filters: Vec<Vec<Part>>,
    pub condition: Option<Link>,
    pub world: Option<Link>,
    /// `Callback<UID>Header`.
    pub objective: Option<String>,
    /// "new" or "changed" against the `vs` build.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Census {
    /// Quest files read.
    pub quests: usize,
    /// Callbacks in the build.
    pub callbacks: usize,
    /// Per event type, after the parameter, quest and change filters.
    pub events: Vec<EventCount>,
    /// Rows matching every filter.
    pub total: usize,
    pub rows: Vec<TriggerRow>,
    /// With `vs`: callbacks of the older build that are gone (same filters).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removed: Option<usize>,
    pub unknown_types: Vec<String>,
}

fn as_i64(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))
}

fn type_of(v: &Value) -> Option<&str> {
    v.get("__type__").and_then(Value::as_str)
}

/// A filter's own words: strings, the names it links to, marker handles, other values.
fn param_text(p: &Value) -> Option<String> {
    let ty = type_of(p)?;
    if GENERIC.contains(&ty) {
        return None;
    }
    let Value::Object(map) = p else { return None };
    let mut words = Vec::new();
    for (k, v) in map {
        if k.starts_with("__") || k == "dwType" || k == "eParamType" {
            continue;
        }
        match v {
            Value::String(s) if !s.is_empty() => words.push(s.clone()),
            Value::Object(_) => match type_of(v) {
                Some("DT_SNO" | "DT_SNO_NAME" | "DT_GBID") => {
                    if let Some(n) = v.get("name").and_then(Value::as_str) {
                        words.push(n.to_string());
                    }
                }
                Some("MarkerHandle") => {
                    let set = v
                        .get("snoMarkerSet")
                        .and_then(|s| s.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("?");
                    let id = v.get("nID").and_then(as_i64).unwrap_or(-1);
                    words.push(format!("{set} #{id}"));
                }
                _ => {}
            },
            Value::Number(n) if k != "dwStringHash" && k != "dwHash" && k != "idValue" => {
                words.push(format!("{k}={n}"))
            }
            _ => {}
        }
    }
    let short = ty.strip_prefix("ScriptEventParam").unwrap_or(ty);
    Some(if words.is_empty() {
        short.to_string()
    } else {
        words.join(" ")
    })
}

/// A copy without `__typeHash__`/`dwType` and other bookkeeping keys, for the change signature.
fn clean(v: &Value) -> Value {
    match v {
        Value::Object(map) => Value::Object(
            map.iter()
                .filter(|(k, _)| !matches!(k.as_str(), "__typeHash__" | "dwType" | "__raw__"))
                .map(|(k, v)| (k.clone(), clean(v)))
                .collect(),
        ),
        Value::Array(a) => Value::Array(a.iter().map(clean).collect()),
        _ => v.clone(),
    }
}

fn arr<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn rows_of(quest: i64, name: &Arc<str>, relpath: &Arc<str>, doc: &Value) -> Vec<Raw> {
    let mut out = Vec::new();
    for (pi, ph) in arr(doc, "arQuestPhases").iter().enumerate() {
        let phase = ph.get("dwUID").and_then(as_i64).unwrap_or(-1);
        for (si, cs) in arr(ph, "arCallbackSets").iter().enumerate() {
            let set = cs.get("dwUID").and_then(as_i64).unwrap_or(-1);
            for (ci, cb) in arr(cs, "arCallbacks").iter().enumerate() {
                let map = cb.get("tScriptMessageMap").unwrap_or(&Value::Null);
                let params: Vec<String> = arr(map, "arEventFilters")
                    .iter()
                    .flat_map(|f| arr(f, "pMessageFilter"))
                    .filter_map(param_text)
                    .collect();
                let sig_src = serde_json::json!({
                    "m": clean(map),
                    "w": cb.get("snoWorld").map(clean),
                    "n": cb.get("nNeeded"),
                });
                out.push(Raw {
                    quest,
                    quest_name: name.clone(),
                    relpath: relpath.clone(),
                    phase,
                    set,
                    callback: cb.get("dwUID").and_then(as_i64).unwrap_or(-1),
                    at: (pi, si, ci),
                    event: map.get("eEventType").and_then(as_i64).unwrap_or(-1),
                    param: params.join(" · "),
                    condition: map
                        .get("snoCondition")
                        .and_then(|c| c.get("name"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    sig: xxhash_rust::xxh3::xxh3_64(sig_src.to_string().as_bytes()),
                });
            }
        }
    }
    out
}

type Built = (usize, Arc<Vec<Raw>>);

/// The census of the most recent indexes, newest first (a re-indexed build replaces its old entry).
static CACHE: Mutex<Vec<(String, Built)>> = Mutex::new(Vec::new());
const CACHE_KEEP: usize = 4;

fn cache() -> std::sync::MutexGuard<'static, Vec<(String, Built)>> {
    // a panic while holding the lock leaves a usable list (entries are inserted whole)
    CACHE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Every callback of a build (cached per index and its `indexed_at`).
fn all_rows(conn: &Connection, src: &Source) -> Result<Built> {
    let key = format!(
        "{}|{}",
        conn.path().unwrap_or(""),
        schema::get_meta(conn, "indexed_at")?.unwrap_or_default()
    );
    if !key.starts_with('|')
        && let Some(hit) = cache()
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, b)| b.clone())
    {
        return Ok(hit);
    }
    let files: Vec<(i64, String, String, i64)> = conn
        .prepare(
            "SELECT f.sno, f.name, f.relpath, f.size FROM file f JOIN grp g ON g.id = f.grp
             WHERE g.name = 'Quest' ORDER BY f.sno",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let quests = files.len();
    let started = std::time::Instant::now();
    let rows: Vec<Raw> = files
        .into_par_iter()
        .filter(|(_, _, _, size)| *size <= MAX_QUEST_BYTES)
        .flat_map_iter(|(sno, name, relpath, _)| {
            let doc = src
                .read(&relpath)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
            let (name, relpath): (Arc<str>, Arc<str>) = (name.into(), relpath.into());
            doc.map(|d| rows_of(sno, &name, &relpath, &d))
                .unwrap_or_default()
        })
        .collect();
    log::info!(
        target: "graph",
        "trigger census: {} callbacks in {quests} quests ({:.1} s)",
        rows.len(),
        started.elapsed().as_secs_f64()
    );
    let built: Built = (quests, Arc::new(rows));
    if !key.starts_with('|') {
        let path = key.rsplit_once('|').map_or("", |(p, _)| p).to_owned();
        let mut cache = cache();
        cache.retain(|(k, _)| k.rsplit_once('|').map_or("", |(p, _)| p) != path);
        cache.insert(0, (key, built.clone()));
        cache.truncate(CACHE_KEEP);
    }
    Ok(built)
}

/// The query's text filters, lowercased once (not again for every callback).
struct TextFilter {
    param: Option<String>,
    quest: Option<String>,
}

impl TextFilter {
    fn new(q: &TriggerQuery) -> TextFilter {
        let prep = |s: Option<&str>| {
            s.map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_lowercase)
        };
        TextFilter {
            param: prep(q.param.as_deref()),
            quest: prep(q.quest.as_deref()),
        }
    }

    fn matches(&self, raw: &Raw) -> bool {
        let has = |hay: &str, needle: &str| hay.to_lowercase().contains(needle);
        if let Some(p) = &self.param
            && !has(&raw.param, p)
            && !raw.condition.as_deref().is_some_and(|c| has(c, p))
        {
            return false;
        }
        if let Some(t) = &self.quest
            && !(has(&raw.quest_name, t) || raw.quest.to_string() == *t)
        {
            return false;
        }
        true
    }
}

type Key = (i64, i64, i64, i64);

fn key_of(r: &Raw) -> Key {
    (r.quest, r.phase, r.set, r.callback)
}

/// The census of one build, optionally against an older one (`vs`: only new or changed callbacks are listed).
pub fn census(
    conn: &Connection,
    src: &Source,
    enums: &EnumTable,
    q: &TriggerQuery,
    vs: Option<(&Connection, &Source)>,
) -> Result<Census> {
    let (quests, rows) = all_rows(conn, src)?;
    let text = TextFilter::new(q);
    let older: Option<HashMap<Key, u64>> = match vs {
        Some((c, s)) => Some(
            all_rows(c, s)?
                .1
                .iter()
                .map(|r| (key_of(r), r.sig))
                .collect(),
        ),
        None => None,
    };
    let change = |r: &Raw| -> Option<&'static str> {
        let older = older.as_ref()?;
        match older.get(&key_of(r)) {
            None => Some("new"),
            Some(&sig) if sig != r.sig => Some("changed"),
            Some(_) => None,
        }
    };
    let removed = match vs {
        Some((c, s)) => {
            let now: std::collections::HashSet<Key> = rows.iter().map(key_of).collect();
            Some(
                all_rows(c, s)?
                    .1
                    .iter()
                    .filter(|r| {
                        !now.contains(&key_of(r))
                            && (q.events.is_empty() || q.events.contains(&r.event))
                            && text.matches(r)
                    })
                    .count(),
            )
        }
        None => None,
    };
    let picked: Vec<(&Raw, Option<&'static str>)> = rows
        .iter()
        .filter(|r| text.matches(r))
        .filter_map(|r| {
            let c = change(r);
            (older.is_none() || c.is_some()).then_some((r, c))
        })
        .collect();
    let mut by_event: BTreeMap<i64, usize> = BTreeMap::new();
    for (r, _) in &picked {
        *by_event.entry(r.event).or_default() += 1;
    }
    let mut events: Vec<EventCount> = by_event
        .into_iter()
        .map(|(value, count)| EventCount {
            value,
            name: enums
                .get("ScriptMessageMap.eEventType", value)
                .map(|n| n.name.clone()),
            count,
        })
        .collect();
    events.sort_by(|a, b| b.count.cmp(&a.count).then(a.value.cmp(&b.value)));
    let listed: Vec<&(&Raw, Option<&'static str>)> = picked
        .iter()
        .filter(|(r, _)| q.events.is_empty() || q.events.contains(&r.event))
        .collect();
    let total = listed.len();
    let page: Vec<&(&Raw, Option<&'static str>)> = listed
        .into_iter()
        .skip(q.offset)
        .take(q.limit.max(1))
        .collect();

    let (out, unknown_types) = render(conn, src, enums, &page)?;
    Ok(Census {
        quests,
        callbacks: rows.len(),
        events,
        total,
        rows: out,
        removed,
        unknown_types,
    })
}

/// Renders callbacks, reading each of their quests once.
fn render(
    conn: &Connection,
    src: &Source,
    enums: &EnumTable,
    page: &[&(&Raw, Option<&'static str>)],
) -> Result<(Vec<TriggerRow>, Vec<String>)> {
    let mut ctx = Ctx::new(conn, enums, logic::attributes(src), Some(src));
    let mut docs: HashMap<i64, Option<Value>> = HashMap::new();
    let mut out = Vec::with_capacity(page.len());
    for (r, change) in page {
        let (r, change) = (*r, *change);
        let doc = docs.entry(r.quest).or_insert_with(|| {
            src.read(&r.relpath)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        });
        let cb = doc.as_ref().and_then(|d| {
            arr(d, "arQuestPhases")
                .get(r.at.0)
                .and_then(|p| arr(p, "arCallbackSets").get(r.at.1))
                .and_then(|s| arr(s, "arCallbacks").get(r.at.2))
                .cloned()
        });
        let cb = cb.unwrap_or(Value::Null);
        let map = cb.get("tScriptMessageMap").unwrap_or(&Value::Null);
        let filters = arr(map, "arEventFilters")
            .iter()
            .flat_map(|f| arr(f, "pMessageFilter"))
            .filter_map(|p| ctx.filter(p))
            .collect();
        let link_at = |ctx: &mut Ctx, v: Option<&Value>| {
            v.and_then(logic::link_of_value).map(|l| ctx.resolve(l))
        };
        let condition = link_at(&mut ctx, map.get("snoCondition"));
        let world = link_at(&mut ctx, cb.get("snoWorld"));
        let quest = entity::target_of(conn, r.quest)?.unwrap_or_else(|| Target {
            sno: Some(r.quest),
            group: Some("Quest".into()),
            name: Some(r.quest_name.to_string()),
            display: None,
            status: "ok",
        });
        out.push(TriggerRow {
            quest,
            phase: r.phase,
            phase_text: ctx.quest_label(r.quest, &format!("Phase{}Description", r.phase)),
            set: r.set,
            callback: r.callback,
            event: ctx.enum_part("eEventType", &["ScriptMessageMap.eEventType"], r.event),
            event_value: r.event,
            needed: cb.get("nNeeded").and_then(as_i64).unwrap_or(1),
            param: r.param.clone(),
            filters,
            condition,
            world,
            objective: ctx.quest_label(r.quest, &format!("Callback{}Header", r.callback)),
            change,
        });
    }
    Ok((out, ctx.take_unknown()))
}

/// What a callback is, before it is rendered: enough to pick callbacks without reading their quests.
#[derive(Debug, Clone, Copy)]
pub struct CallbackInfo<'a> {
    pub quest: i64,
    pub phase: i64,
    pub event: i64,
    /// The filters that name something, as plain text.
    pub param: &'a str,
    /// The callback's condition's name.
    pub condition: Option<&'a str>,
}

/// Every callback of a build that `pick` keeps, rendered like the census rows (in quest order).
pub fn callbacks_where(
    conn: &Connection,
    src: &Source,
    enums: &EnumTable,
    pick: impl Fn(&CallbackInfo) -> bool,
) -> Result<Vec<TriggerRow>> {
    let (_, rows) = all_rows(conn, src)?;
    let picked: Vec<(&Raw, Option<&'static str>)> = rows
        .iter()
        .filter(|r| {
            pick(&CallbackInfo {
                quest: r.quest,
                phase: r.phase,
                event: r.event,
                param: &r.param,
                condition: r.condition.as_deref(),
            })
        })
        .map(|r| (r, None))
        .collect();
    let page: Vec<&(&Raw, Option<&'static str>)> = picked.iter().collect();
    Ok(render(conn, src, enums, &page)?.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parameters_name_what_is_listened_for() {
        let s = json!({"__type__": "ScriptEventParamString", "dwType": 1, "eParamType": 6, "dwStringHash": 0,
            "szString": "TEST_MESSAGE"});
        assert_eq!(param_text(&s).as_deref(), Some("TEST_MESSAGE"));
        let a = json!({"__type__": "ScriptEventParamActor", "snoActor": {"__type__": "DT_SNO", "name": "Test_Actor"}});
        assert_eq!(param_text(&a).as_deref(), Some("Test_Actor"));
        let m = json!({"__type__": "ScriptEventParamMarkerHandle", "tMarkerHandle": {"__type__": "MarkerHandle",
            "snoMarkerSet": {"__type__": "DT_SNO", "name": "Test_Set"}, "nID": 7}});
        assert_eq!(param_text(&m).as_deref(), Some("Test_Set #7"));
        assert_eq!(
            param_text(&json!({"__type__": "ScriptEventParamAllowAny"})),
            None
        );
        let c = json!({"__type__": "ScriptEventParamCurrency", "eParamType": 50, "eType": 25});
        assert_eq!(param_text(&c).as_deref(), Some("eType=25"));
    }
}
