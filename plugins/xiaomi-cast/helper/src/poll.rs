// SPDX-License-Identifier: GPL-3.0-only
//! One cancellable read at a time. Keep a stable cadence on success and
//! back off from completion on failure. Only a control acknowledgement or a real sample restarts
//! the budget (the host has a 30 s state deadline).
use crate::types::XiaomiPlayStatus;
use std::{future::Future, time::Duration};
use tokio::time::{sleep_until, timeout_at, Instant};

const BUDGET: Duration = Duration::from_secs(26);
const SETTLE: Duration = Duration::from_millis(2200);
const INTERVAL: Duration = Duration::from_secs(2);

pub type Sample = Result<XiaomiPlayStatus, &'static str>;

pub struct Poll {
    last_ok: Instant,
    next: Instant,
    failures: u32,
    last_auth_error: bool,
}

impl Default for Poll {
    fn default() -> Self {
        let now = Instant::now();
        Self {
            last_ok: now,
            next: now + SETTLE,
            failures: 0,
            last_auth_error: false,
        }
    }
}

impl Poll {
    pub fn auth_failed(&self) -> bool {
        self.last_auth_error
    }

    pub async fn read(
        &self,
        request: impl Future<Output = Result<XiaomiPlayStatus, String>>,
    ) -> Sample {
        sleep_until(self.next).await;
        let limit = self.last_ok + BUDGET;
        if Instant::now() >= limit {
            return Err("deadline");
        }
        let seconds = if self.failures == 0 { 5 } else { 8 };
        match timeout_at(
            limit.min(Instant::now() + Duration::from_secs(seconds)),
            request,
        )
        .await
        {
            Err(_) => Err("timeout"),
            Ok(Err(e)) if e.starts_with("AUTH_EXPIRED:") => Err("auth"),
            Ok(Err(e)) if e.starts_with("小米云请求网络异常") => Err("network"),
            Ok(Err(e)) if e.starts_with("解析音箱播放状态失败") => Err("response"),
            Ok(Err(_)) => Err("request"),
            Ok(Ok(status)) => Ok(status),
        }
    }

    pub fn record(&mut self, sample: &Sample, log: impl FnOnce(&str, u32, u64)) -> bool {
        let now = Instant::now();
        let elapsed = now.duration_since(self.last_ok);
        if let Err(kind) = sample {
            if *kind != "deadline" {
                self.failures += 1;
                self.last_auth_error = *kind == "auth";
            }
            log(kind, self.failures, elapsed.as_millis() as u64);
            let delay = Duration::from_secs((self.failures + 1).min(4) as u64);
            self.next = (now + delay).min(self.last_ok + BUDGET);
            return elapsed >= BUDGET;
        }
        if self.failures > 0 {
            log("recovered", self.failures, elapsed.as_millis() as u64);
        }
        self.last_ok = now;
        // Count the successful request itself towards the normal period.
        // A very slow read must not trigger a burst of overdue requests.
        self.next = if self.failures > 0 {
            now + INTERVAL
        } else {
            (self.next + INTERVAL).max(now + Duration::from_millis(500))
        };
        self.failures = 0;
        self.last_auth_error = false;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::pending;
    fn sample() -> XiaomiPlayStatus {
        XiaomiPlayStatus {
            status: 1,
            position_reported: false,
            position_sec: 0.,
            volume: None,
            duration_sec: 120.,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn successful_poll_cadence_includes_network_time_without_catching_up() {
        let mut poll = Poll::default();
        for delay in [350, 1200, 2400] {
            let mut previous: Option<Instant> = None;
            for _ in 0..3 {
                let result = poll
                    .read(async {
                        tokio::time::sleep(Duration::from_millis(delay)).await;
                        Ok(sample())
                    })
                    .await;
                assert!(!poll.record(&result, |_, _, _| panic!("unexpected failure")));
                if let Some(last) = previous {
                    let elapsed = Instant::now() - last;
                    assert_eq!(elapsed, Duration::from_millis((delay + 500).max(2000)));
                    println!(
                        "request_ms={delay} completion_gap_ms={}",
                        elapsed.as_millis()
                    );
                }
                previous = Some(Instant::now());
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn fast_errors_do_not_drop_link_and_recovery_resets_budget() {
        let mut poll = Poll::default();
        for _ in 0..3 {
            let result = poll.read(async { Err("private error".into()) }).await;
            assert!(!poll.record(&result, |kind, _, _| assert_eq!(kind, "request")));
        }
        let ok = poll.read(async { Ok(sample()) }).await;
        assert!(!poll.record(&ok, |kind, n, _| assert_eq!((kind, n), ("recovered", 3))));
        assert_eq!(poll.failures, 0);
        assert_eq!(poll.next, Instant::now() + INTERVAL);
    }

    #[tokio::test(start_paused = true)]
    async fn stalled_queries_back_off_and_finish_before_host_timeout() {
        let mut poll = Poll::default();
        let start = Instant::now();
        for n in 1..=3 {
            let result = poll.read(pending()).await;
            assert_eq!(
                poll.record(&result, |kind, count, _| assert_eq!(
                    (kind, count),
                    ("timeout", n)
                )),
                n == 3
            );
            if n == 1 {
                assert_eq!(start.elapsed(), SETTLE + Duration::from_secs(5));
            }
            if n == 2 {
                assert_eq!(start.elapsed(), SETTLE + Duration::from_secs(15));
            }
        }
        assert_eq!(start.elapsed(), BUDGET);
    }
}
