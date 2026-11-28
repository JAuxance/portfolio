//! A small in-memory rate limiter for the login endpoint: at most `max`
//! attempts per client address in each time window. One process, one admin —
//! no shared store needed.

use std::{
    collections::HashMap,
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

pub struct RateLimiter {
    max: u32,
    window: Duration,
    hits: Mutex<HashMap<IpAddr, (Instant, u32)>>,
}

impl RateLimiter {
    pub fn new(max: u32, window: Duration) -> Self {
        Self { max, window, hits: Mutex::new(HashMap::new()) }
    }

    /// Records an attempt. Returns `false` when the caller is over the limit.
    pub fn try_acquire(&self, key: IpAddr) -> bool {
        self.try_acquire_at(key, Instant::now())
    }

    fn try_acquire_at(&self, key: IpAddr, now: Instant) -> bool {
        let mut hits = self.hits.lock().expect("rate limiter lock");
        // Keep the map from growing without bound under a scan.
        if hits.len() > 10_000 {
            hits.retain(|_, (start, _)| now.duration_since(*start) < self.window);
        }
        let entry = hits.entry(key).or_insert((now, 0));
        if now.duration_since(entry.0) >= self.window {
            *entry = (now, 0);
        }
        entry.1 += 1;
        entry.1 <= self.max
    }

    /// Forgets a client's attempts (after a successful login).
    pub fn reset(&self, key: IpAddr) {
        self.hits.lock().expect("rate limiter lock").remove(&key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(10, 0, 0, 1));
    const B: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(10, 0, 0, 2));

    #[test]
    fn blocks_after_the_limit_and_per_address() {
        let limiter = RateLimiter::new(3, Duration::from_secs(60));
        let now = Instant::now();
        assert!((0..3).all(|_| limiter.try_acquire_at(A, now)));
        assert!(!limiter.try_acquire_at(A, now));
        assert!(limiter.try_acquire_at(B, now), "another address is unaffected");
    }

    #[test]
    fn window_expires_and_reset_clears() {
        let limiter = RateLimiter::new(1, Duration::from_secs(60));
        let now = Instant::now();
        assert!(limiter.try_acquire_at(A, now));
        assert!(!limiter.try_acquire_at(A, now + Duration::from_secs(59)));
        assert!(limiter.try_acquire_at(A, now + Duration::from_secs(61)));
        assert!(!limiter.try_acquire_at(A, now + Duration::from_secs(62)));
        limiter.reset(A);
        assert!(limiter.try_acquire_at(A, now + Duration::from_secs(63)));
    }
}
