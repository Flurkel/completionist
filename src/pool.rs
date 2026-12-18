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

/// Like `run_parallel`, but in parts of `size` jobs, calling `before(part)` before each part
/// (used to ask Steam many things in one server request). `on_result` gets the index in `jobs`.
pub fn run_in_parts<J, R, W, F>(jobs: &[J], size: usize, mut before: impl FnMut(&[J]), work: W, mut on_result: F)
where
    J: Sync,
    R: Send,
    W: Fn(&J) -> R + Sync,
    F: FnMut(usize, R) -> bool,
{
    let mut offset = 0;
    for part in jobs.chunks(size.max(1)) {
        before(part);
        let mut go = true;
        run_parallel(part, &work, |i, result| {
            go = on_result(offset + i, result);
            go
        });
        if !go {
            return;
        }
        offset += part.len();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_keep_the_right_index() {
        let jobs: Vec<u32> = (0..250).collect();
        let mut parts = Vec::new();
        let mut seen = vec![0; 250];
        run_in_parts(&jobs, 100, |p| parts.push(p.len()), |j| j * 3, |i, r| {
            assert_eq!(r, jobs[i] * 3);
            seen[i] += 1;
            true
        });
        assert_eq!(parts, vec![100, 100, 50]);
        assert!(seen.iter().all(|&n| n == 1));
    }

    #[test]
    fn parts_stop_early() {
        let jobs: Vec<u32> = (0..1000).collect();
        let mut parts = 0;
        let mut count = 0;
        run_in_parts(&jobs, 10, |_| parts += 1, |j| *j, |_, _| {
            count += 1;
            count < 15
        });
        assert!(parts <= 2);
    }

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
