//! When hostd is started again: the rules of the systemd unit (service/linux/homenode.service).
use std::time::{Duration, Instant};

const WAIT: Duration = Duration::from_secs(5);
const WITHIN: Duration = Duration::from_secs(5 * 60);
const STARTS: usize = 5;

#[derive(Debug, PartialEq)]
pub enum Next {
    /// After this time.
    Again(Duration),
    End,
}

#[derive(Default)]
pub struct Restarts {
    starts: Vec<Instant>,
}

impl Restarts {
    pub fn started(&mut self, now: Instant) {
        self.starts.push(now);
    }

    /// `code` is the exit code of hostd, or none when it did not start.
    pub fn after(&mut self, code: Option<i32>, now: Instant) -> Next {
        // Stopped by the user. A wrong command line (2) or setting (78) stays wrong.
        if matches!(code, Some(0 | 2 | 78)) {
            return Next::End;
        }
        self.starts
            .retain(|start| now.duration_since(*start) < WITHIN);
        if self.starts.len() < STARTS {
            Next::Again(WAIT)
        } else {
            Next::End
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_crash_is_started_again_a_few_times() {
        let now = Instant::now();
        let mut restarts = Restarts::default();
        for _ in 1..STARTS {
            restarts.started(now);
            assert_eq!(restarts.after(Some(1), now), Next::Again(WAIT));
        }
        restarts.started(now);
        assert_eq!(restarts.after(Some(1), now), Next::End);
    }

    #[test]
    fn a_crash_now_and_then_is_always_started_again() {
        let mut now = Instant::now();
        let mut restarts = Restarts::default();
        for _ in 0..4 * STARTS {
            restarts.started(now);
            now += WITHIN / 4;
            assert_eq!(restarts.after(None, now), Next::Again(WAIT));
        }
    }

    #[test]
    fn a_stop_and_what_stays_wrong_are_the_end() {
        for code in [0, 2, 78] {
            let mut restarts = Restarts::default();
            restarts.started(Instant::now());
            assert_eq!(restarts.after(Some(code), Instant::now()), Next::End);
        }
    }
}
