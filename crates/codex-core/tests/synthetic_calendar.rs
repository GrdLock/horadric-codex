//! The clock report over an invented build (__synthetic__).
mod common;

use codex_core::calendar::{CalKind, report};
use codex_core::enums::EnumTable;
use common::{Export, sno};
use serde_json::json;

#[test]
fn clock_dependent_entries() {
    let e = Export::new();
    e.write("Season", "Season 99", 9401, json!({}));
    e.write(
        "Condition",
        "Test_Season_99_Active",
        9402,
        json!({"ptRootCondition": [{"__type__": "SeasonSubcondition", "eComparisonOp": 0,
                                    "snoSeason": sno(9401, "Season", "Season 99")}]}),
    );
    e.write(
        "Quest",
        "Test_Uses_Season",
        9403,
        json!({"snoCondition": sno(9402, "Condition", "Test_Season_99_Active")}),
    );
    e.write("WorldState", "Test_Anniversary_Event", 9404, json!({}));
    e.strings("TestHolidayText", 9405, &[("Name", "Happy days")]);
    e.write("Actor", "Test_Holiday_Lamp", 9406, json!({}));
    e.table(
        "Test_DungeonStates",
        9407,
        3,
        &[
            ("Test_Daily_Monday", json!({})),
            ("Test_Daily_Tuesday", json!({})),
            ("Test_Mayor_Update", json!({})),
        ],
    );
    let mut vars = vec![(
        "Test_Odd_Timer",
        json!({"nResetDuration": 4242, "nResetInterval": 300}),
    )];
    let usual: Vec<String> = (0..6).map(|i| format!("Test_Usual_{i}")).collect();
    for u in &usual {
        vars.push((
            u.as_str(),
            json!({"nResetDuration": 300, "nResetInterval": 300}),
        ));
    }
    e.table("Test_DesignerVariables", 9408, 45, &vars);
    let (conn, src) = e.index("b", "B");

    let r = report(&conn, &src, &EnumTable::seed()).unwrap();
    let find = |name: &str| {
        r.rows
            .iter()
            .find(|x| x.row.as_deref() == Some(name) || (x.row.is_none() && x.file.name == name))
            .unwrap_or_else(|| panic!("{name} missing"))
    };
    let season = find("Test_Season_99_Active");
    assert_eq!(season.kind, CalKind::Season);
    assert!(season.what.contains("Season 99"));
    assert_eq!(season.used_by, 1);
    assert_eq!(season.used_by_files[0].name, "Test_Uses_Season");

    assert_eq!(find("Test_Anniversary_Event").kind, CalKind::Event);
    assert_eq!(find("TestHolidayText").kind, CalKind::Event);
    let monday = find("Test_Daily_Monday");
    assert_eq!(monday.kind, CalKind::Date);
    assert_eq!(monday.word.as_deref(), Some("monday"));
    assert_eq!(monday.found_by, "name");

    let timer = find("Test_Odd_Timer");
    assert_eq!(timer.kind, CalKind::Timer);
    assert!(timer.what.contains("4242"));

    for absent in ["Test_Holiday_Lamp", "Test_Mayor_Update", "Test_Usual_0"] {
        assert!(
            !r.rows
                .iter()
                .any(|x| x.file.name == absent || x.row.as_deref() == Some(absent)),
            "{absent} should be left out"
        );
    }
}
