//! The main window's size, position and maximized state across launches, kept in `<home>/window.json`.
//!
//! The window starts hidden; [`restore`] places it before the page shows it, so it never jumps. Without a saved
//! state (or when the saved spot is on no monitor any more) it opens at a share of the monitor's work area, or
//! maximized on a small screen. Bounds are physical pixels (`outer_position` + `inner_size`, which is what
//! `set_position` + `set_size` take back); the normal bounds are kept while the window is maximized, and a
//! minimized window is never saved as such.

use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

const FILE: &str = "window.json";
/// The smallest window (logical pixels), as `minWidth` / `minHeight` in tauri.conf.json.
const MIN: (f64, f64) = (960.0, 600.0);
/// The size the window opens at first (logical pixels), at least.
const PREFERRED: (f64, f64) = (1400.0, 900.0);
/// The share of the work area a first window takes on a large screen.
const SHARE: (f64, f64) = (0.8, 0.85);
/// The widest a first window gets (logical pixels), so an ultrawide monitor doesn't get a window most of its width.
const MAX_WIDTH: f64 = 1920.0;
/// How much of a saved window must still be on a monitor (physical pixels) to be put back there.
const VISIBLE: (i64, i64) = (200, 40);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    /// The normal (not maximized) bounds.
    #[serde(flatten)]
    pub rect: Rect,
    pub maximized: bool,
}

/// A monitor's work area (physical pixels) and its scale factor.
#[derive(Debug, Clone, Copy)]
pub struct Screen {
    pub work: Rect,
    pub scale: f64,
}

/// The state seen last, written when the app exits.
#[derive(Default)]
pub struct Track(Mutex<Option<Saved>>);

fn overlap(a0: i64, a1: i64, b0: i64, b1: i64) -> i64 {
    (a1.min(b1) - a0.max(b0)).max(0)
}

/// Where a saved window goes back to: on the monitor that shows its top edge, shrunk to that work area if it got
/// bigger than it. `None` when no monitor shows enough of it (unplugged, moved or changed screens) or the saved size is
/// below the window's minimum on that monitor.
pub fn fit(saved: Rect, screens: &[Screen]) -> Option<Rect> {
    let (x0, y0) = (saved.x as i64, saved.y as i64);
    let x1 = x0 + saved.width as i64;
    screens.iter().find_map(|s| {
        let w = s.work;
        let (wx0, wy0) = (w.x as i64, w.y as i64);
        let (wx1, wy1) = (wx0 + w.width as i64, wy0 + w.height as i64);
        // the title bar has to be reachable: the top edge inside the work area, with enough of it across
        let top_ok = y0 >= wy0 && y0 + VISIBLE.1 <= wy1;
        let across = overlap(x0, x1, wx0, wx1);
        if !top_ok || across < VISIBLE.0.min(saved.width as i64) {
            return None;
        }
        let min_w = (MIN.0 * s.scale * 0.95) as u32;
        let min_h = (MIN.1 * s.scale * 0.95) as u32;
        if saved.width < min_w || saved.height < min_h {
            return None;
        }
        let mut r = saved;
        if r.width > w.width {
            r.width = w.width;
            r.x = w.x;
        }
        if r.height > w.height {
            r.height = w.height;
            r.y = w.y;
        }
        Some(r)
    })
}

/// The first window on a screen: a share of the work area (at least the preferred size, at most `MAX_WIDTH` across),
/// centred; maximized when the work area is too small for the preferred size. The bounds are what un-maximizing goes back to.
pub fn default_for(s: Screen) -> Saved {
    let w = s.work;
    let (lw, lh) = (w.width as f64 / s.scale, w.height as f64 / s.scale);
    let small = lw < PREFERRED.0 + 80.0 || lh < PREFERRED.1 + 60.0;
    let (cw, ch) = if small {
        (lw * 0.9, lh * 0.9)
    } else {
        (
            (lw * SHARE.0).clamp(PREFERRED.0, MAX_WIDTH),
            (lh * SHARE.1).max(PREFERRED.1),
        )
    };
    let cw = cw.max(MIN.0).min(lw);
    let ch = ch.max(MIN.1).min(lh);
    let width = (cw * s.scale).round() as u32;
    let height = (ch * s.scale).round() as u32;
    Saved {
        rect: Rect {
            x: w.x + (w.width.saturating_sub(width) / 2) as i32,
            y: w.y + (w.height.saturating_sub(height) / 2) as i32,
            width,
            height,
        },
        maximized: small,
    }
}

fn screen_of(m: &Monitor) -> Screen {
    let a = m.work_area();
    Screen {
        work: Rect {
            x: a.position.x,
            y: a.position.y,
            width: a.size.width,
            height: a.size.height,
        },
        scale: m.scale_factor(),
    }
}

fn read(home: &Path) -> Option<Saved> {
    let text = std::fs::read_to_string(home.join(FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Places the (still hidden) main window: the saved state when it still fits a monitor, otherwise the default.
pub fn restore(window: &WebviewWindow) {
    let screens: Vec<Screen> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(screen_of)
        .collect();
    let saved = crate::app_home().ok().and_then(|h| read(&h));
    let placed = saved.and_then(|s| {
        fit(s.rect, &screens).map(|rect| Saved {
            rect,
            maximized: s.maximized,
        })
    });
    let placed = placed.or_else(|| {
        let monitor = window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| window.primary_monitor().ok().flatten())?;
        Some(default_for(screen_of(&monitor)))
    });
    let Some(p) = placed else {
        return; // no monitor information: keep the size from tauri.conf.json
    };
    // position first: moving to a monitor with another scale can resize the window
    let _ = window.set_position(PhysicalPosition::new(p.rect.x, p.rect.y));
    let _ = window.set_size(PhysicalSize::new(p.rect.width, p.rect.height));
    if p.maximized {
        // on a hidden window this only marks it; it opens maximized when shown
        let _ = window.maximize();
    }
    if let Ok(mut t) = window.state::<Track>().0.lock() {
        *t = Some(p);
    }
}

/// Notes the window's bounds after a move or resize (not while minimized; the normal bounds stay while maximized).
pub fn note(window: &tauri::Window) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let track = window.state::<Track>();
    let Ok(mut t) = track.0.lock() else {
        return;
    };
    let rect = if maximized {
        match *t {
            Some(s) => s.rect,
            None => return,
        }
    } else {
        let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) else {
            return;
        };
        Rect {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        }
    };
    *t = Some(Saved { rect, maximized });
}

/// Writes the last state seen (when the app exits).
pub fn save(app: &AppHandle) {
    let Some(state) = app.state::<Track>().0.lock().ok().and_then(|t| *t) else {
        return;
    };
    let Ok(home) = crate::app_home() else {
        return;
    };
    let written = std::fs::create_dir_all(&home)
        .map_err(anyhow::Error::from)
        .and_then(|()| Ok(serde_json::to_vec_pretty(&state)?))
        .and_then(|bytes| codex_core::util::write_atomic(&home.join(FILE), &bytes));
    if let Err(e) = written {
        log::warn!("can't save the window size: {e:#}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FHD: Screen = Screen {
        work: Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1032,
        },
        scale: 1.0,
    };
    const QHD: Screen = Screen {
        work: Rect {
            x: 0,
            y: 0,
            width: 2560,
            height: 1392,
        },
        scale: 1.0,
    };

    #[test]
    fn first_window_takes_a_share_or_is_maximized_on_small_screens() {
        // 80 % of 2560 is 2048, capped at 1920 across
        let big = default_for(QHD);
        assert!(!big.maximized);
        assert_eq!((big.rect.width, big.rect.height), (1920, 1183));
        assert_eq!(big.rect.x, (2560 - 1920) / 2);

        // an ultrawide gets the same 1920, centred; at 150 % the cap is in logical pixels
        let wide = default_for(Screen {
            work: Rect {
                x: 0,
                y: 0,
                width: 3440,
                height: 1392,
            },
            scale: 1.0,
        });
        assert_eq!((wide.rect.x, wide.rect.width), ((3440 - 1920) / 2, 1920));
        let uhd = default_for(Screen {
            work: Rect {
                x: 0,
                y: 0,
                width: 3840,
                height: 2088,
            },
            scale: 1.5,
        });
        assert_eq!(uhd.rect.width, 2880);

        // 1920×1032 fits the preferred size: 80 % across, at least 900 high
        let fhd = default_for(FHD);
        assert!(!fhd.maximized);
        assert_eq!((fhd.rect.width, fhd.rect.height), (1536, 900));

        // a 1366×728 laptop, or 1920×1032 at 150 % (1280×688 logical), opens maximized
        let laptop = Screen {
            work: Rect {
                x: 0,
                y: 0,
                width: 1366,
                height: 728,
            },
            scale: 1.0,
        };
        assert!(default_for(laptop).maximized);
        let scaled = Screen { scale: 1.5, ..FHD };
        let d = default_for(scaled);
        assert!(d.maximized);
        assert!(d.rect.width >= (MIN.0 * 1.5) as u32 && d.rect.width <= 1920);
    }

    #[test]
    fn saved_bounds_come_back_only_where_a_monitor_shows_them() {
        let saved = Rect {
            x: 100,
            y: 80,
            width: 1500,
            height: 950,
        };
        assert_eq!(fit(saved, &[FHD]), Some(saved));
        // on a second monitor that is gone now
        let right = Rect { x: 2100, ..saved };
        assert_eq!(fit(right, &[FHD]), None);
        // the second monitor is back
        let second = Screen {
            work: Rect {
                x: 1920,
                y: 0,
                width: 1920,
                height: 1032,
            },
            scale: 1.0,
        };
        assert_eq!(fit(right, &[FHD, second]), Some(right));
        // title bar above the top of the screen
        assert_eq!(fit(Rect { y: -200, ..saved }, &[FHD]), None);
        // bigger than the screen now: shrunk to it
        let huge = Rect {
            x: 10,
            y: 10,
            width: 2400,
            height: 1300,
        };
        assert_eq!(
            fit(huge, &[FHD]),
            Some(Rect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1032
            })
        );
        // smaller than the minimum on a 150 % screen (saved at 100 %)
        let small = Rect {
            x: 0,
            y: 0,
            width: 1000,
            height: 650,
        };
        assert_eq!(fit(small, &[Screen { scale: 1.5, ..FHD }]), None);
    }

    #[test]
    fn state_file_round_trips() {
        let s = Saved {
            rect: Rect {
                x: -8,
                y: 20,
                width: 1600,
                height: 1000,
            },
            maximized: true,
        };
        let text = serde_json::to_string(&s).unwrap();
        assert_eq!(
            text,
            r#"{"x":-8,"y":20,"width":1600,"height":1000,"maximized":true}"#
        );
        assert_eq!(serde_json::from_str::<Saved>(&text).unwrap(), s);
    }
}
