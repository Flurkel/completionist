//! Runs many slow jobs (Steam requests) a few at a time.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;

/// How many requests we send to Steam at the same time.
pub const WORKERS: usize = 6;

/// Runs `work` for every job on `WORKERS` threads. `on_result(job index, result)` is called
/// on the calling thread as results come in; return `false` from it to stop early.
pub fn run_parallel<J, R, W, F>(jobs: &[J], work: W, mut on_result: F)
where
    J: Sync,
    R: Send,
    W: Fn(&J) -> R + Sync,
    F: FnMut(usize, R) -> bool,
{
    let next = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    thread::scope(|s| {
        let (tx, rx) = mpsc::channel();
        for _ in 0..WORKERS.min(jobs.len()) {
            let tx = tx.clone();
            let (next, stop, work) = (&next, &stop, &work);
            s.spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some(job) = jobs.get(i) else { break };
                    if tx.send((i, work(job))).is_err() {
                        break;
                    }
                }
            });
        }
        drop(tx);
        for (i, result) in rx {
            if !on_result(i, result) {
                stop.store(true, Ordering::Relaxed);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_every_job_once() {
        let jobs: Vec<u32> = (0..100).collect();
        let mut seen = vec![0; 100];
        run_parallel(&jobs, |j| j * 2, |i, r| {
            assert_eq!(r, jobs[i] * 2);
            seen[i] += 1;
            true
        });
        assert!(seen.iter().all(|&n| n == 1));
    }

    #[test]
    fn can_stop_early() {
        let jobs: Vec<u32> = (0..10_000).collect();
        let mut count = 0;
        run_parallel(&jobs, |j| *j, |_, _| {
            count += 1;
            count < 5
        });
        assert!(count < 10_000);
    }
}
