//! Job slots that free themselves. A background job (index, snapshot, compare, d4data, extract) takes a slot so only
//! one runs per build or kind; the [`Guard`] made with it gives the slot back when the job ends, when its thread
//! panics, or when the thread never starts, so a failed start or a crash never leaves "already running" behind.

use std::sync::{Mutex, PoisonError};

/// Shown when a job's thread panicked instead of finishing.
pub const PANIC_MESSAGE: &str =
    "Stopped by an internal error; see the activity feed. You can start it again.";

/// Runs its closure once, when dropped. The closure is told whether the thread is unwinding from a panic (the job
/// sends no result of its own then, so the closure reports the failure).
pub struct Guard<F: FnOnce(bool)> {
    on_drop: Option<F>,
}

impl<F: FnOnce(bool)> Guard<F> {
    pub fn new(on_drop: F) -> Self {
        Self {
            on_drop: Some(on_drop),
        }
    }
}

impl<F: FnOnce(bool)> Drop for Guard<F> {
    fn drop(&mut self) {
        if let Some(f) = self.on_drop.take() {
            let panicked = std::thread::panicking();
            if panicked {
                log::error!("a background job stopped with an internal error");
            }
            f(panicked);
        }
    }
}

/// Changes a slot even when a panic poisoned its lock, and clears the poison so the slot works again.
pub fn clear<T>(slot: &Mutex<T>, change: impl FnOnce(&mut T)) {
    change(&mut slot.lock().unwrap_or_else(PoisonError::into_inner));
    slot.clear_poison();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Arc;

    #[test]
    fn the_slot_is_freed_when_the_job_ends_panics_or_never_starts() {
        let slots: Arc<Mutex<HashMap<String, ()>>> = Arc::default();
        let panics = Arc::new(Mutex::new(Vec::new()));
        let take = |id: &str| {
            slots.lock().unwrap().insert(id.to_owned(), ());
            let (slots, panics, id) = (slots.clone(), panics.clone(), id.to_owned());
            Guard::new(move |panicked| {
                clear(&slots, |m| {
                    m.remove(&id);
                });
                if panicked {
                    panics.lock().unwrap().push(id);
                }
            })
        };

        // ends normally
        let guard = take("done");
        std::thread::spawn(move || drop(guard)).join().unwrap();

        // panics while holding the slot's lock (poisoning it)
        let guard = take("crash");
        let held = slots.clone();
        let crashed = std::thread::spawn(move || {
            let _guard = guard;
            let _lock = held.lock().unwrap();
            panic!("__synthetic__ job failure");
        })
        .join();
        assert!(crashed.is_err());

        // never starts: the closure (holding the guard) is dropped unused
        let guard = take("unstarted");
        let job = move || drop(guard);
        drop(job);

        let left = slots.lock().expect("the poison was cleared");
        assert!(left.is_empty(), "{:?}", left.keys().collect::<Vec<_>>());
        assert_eq!(*panics.lock().unwrap(), vec!["crash".to_owned()]);
    }
}
