//! Bounded in-memory dedupe set with FIFO/LRU-style eviction.
//!
//! The processor uses this to discard JetStream redeliveries of the same
//! `event_id` while keeping memory strictly bounded. It is deliberately small
//! and dependency-free so its eviction behaviour can be tested exactly.

use std::collections::{HashSet, VecDeque};

#[derive(Debug, Clone)]
pub struct BoundedDedupe {
    capacity: usize,
    set: HashSet<String>,
    order: VecDeque<String>,
    inserted: u64,
    duplicates: u64,
    evicted: u64,
}

impl BoundedDedupe {
    pub fn new(capacity: usize) -> Self {
        let capacity = capacity.max(1);
        Self {
            capacity,
            set: HashSet::with_capacity(capacity.min(1_000_000)),
            order: VecDeque::with_capacity(capacity.min(1_000_000)),
            inserted: 0,
            duplicates: 0,
            evicted: 0,
        }
    }

    /// Returns `true` if `event_id` is new and records it (evicting the oldest
    /// entry when full). Returns `false` when the id is already present.
    pub fn check_and_insert(&mut self, event_id: &str) -> bool {
        if self.set.contains(event_id) {
            self.duplicates += 1;
            return false;
        }
        if self.set.len() >= self.capacity {
            if let Some(oldest) = self.order.pop_front() {
                self.set.remove(&oldest);
                self.evicted += 1;
            }
        }
        // Own the id only once; the order queue duplicates the string. Event
        // ids are 64 hex chars, so the overhead is bounded and predictable.
        self.set.insert(event_id.to_string());
        self.order.push_back(event_id.to_string());
        self.inserted += 1;
        true
    }

    /// Returns whether the id is currently remembered, without modifying it.
    pub fn contains(&self, event_id: &str) -> bool {
        self.set.contains(event_id)
    }

    pub fn len(&self) -> usize {
        self.set.len()
    }

    pub fn is_empty(&self) -> bool {
        self.set.is_empty()
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn stats(&self) -> DedupeStats {
        DedupeStats {
            capacity: self.capacity,
            len: self.set.len(),
            inserted: self.inserted,
            duplicates: self.duplicates,
            evicted: self.evicted,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DedupeStats {
    pub capacity: usize,
    pub len: usize,
    pub inserted: u64,
    pub duplicates: u64,
    pub evicted: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicates_are_rejected_without_changing_order() {
        let mut dedupe = BoundedDedupe::new(4);
        assert!(dedupe.check_and_insert("a"));
        assert!(!dedupe.check_and_insert("a"));
        assert!(dedupe.check_and_insert("b"));
        assert_eq!(dedupe.len(), 2);
        assert_eq!(dedupe.stats().duplicates, 1);
        assert_eq!(dedupe.stats().inserted, 2);
        assert!(dedupe.contains("a"));
        assert!(!dedupe.contains("c"));
    }

    #[test]
    fn eviction_is_bounded_and_oldest_first() {
        let mut dedupe = BoundedDedupe::new(3);
        for id in ["a", "b", "c"] {
            assert!(dedupe.check_and_insert(id));
        }
        assert!(dedupe.check_and_insert("d"));
        assert_eq!(dedupe.len(), 3);
        assert!(!dedupe.contains("a"));
        assert!(dedupe.contains("b") && dedupe.contains("c") && dedupe.contains("d"));
        assert_eq!(dedupe.stats().evicted, 1);

        // "a" was evicted, so it is accepted as new again and evicts "b".
        assert!(dedupe.check_and_insert("a"));
        assert!(!dedupe.contains("b"));
        assert_eq!(dedupe.len(), 3);
        assert_eq!(dedupe.stats().evicted, 2);
    }

    #[test]
    fn zero_capacity_is_clamped_to_one() {
        let mut dedupe = BoundedDedupe::new(0);
        assert_eq!(dedupe.capacity(), 1);
        assert!(dedupe.check_and_insert("x"));
        assert!(!dedupe.check_and_insert("x"));
        assert!(dedupe.check_and_insert("y"));
        assert_eq!(dedupe.len(), 1);
    }
}
