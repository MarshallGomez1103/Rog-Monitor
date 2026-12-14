//! Issue order for the fan channels.
//!
//! Electron runs every ipcMain handler on one JS thread, in the order the renderer sent the
//! calls: the synchronous part of a handler (everything up to its first `await`) never overlaps
//! another handler and runs in issue order. Tauri runs commands as tasks on a thread pool, so
//! two calls made in the same tick could otherwise run in either order (the second
//! set-gaming-cap could land first and be overwritten by the first).
//!
//! Every fan call takes a ticket when its IPC message arrives (on the main thread, in arrival
//! order) and waits for its turn. It holds the turn while it runs synchronously and gives it up
//! the first time it waits (a pkexec running, as in Electron) or when it finishes; a channel that
//! blocks in Electron (get-fan-config runs spawnSync) holds it until it finishes.

use std::collections::BTreeSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::Mutex;
use std::task::{Context, Poll, Waker};

/// One queue of tickets.
#[derive(Default)]
pub struct Queue {
    st: Mutex<State>,
}

#[derive(Default)]
struct State {
    next_ticket: u64,
    serving: u64,
    /// tickets dropped before their turn
    abandoned: BTreeSet<u64>,
    waiting: Vec<Waker>,
}

impl Queue {
    pub const fn new() -> Self {
        Queue { st: Mutex::new(State { next_ticket: 0, serving: 0, abandoned: BTreeSet::new(), waiting: Vec::new() }) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.st.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Takes the next ticket. Call it where the calls arrive in order.
    pub fn ticket(&'static self) -> Ticket {
        let mut st = self.lock();
        let seq = st.next_ticket;
        st.next_ticket += 1;
        Ticket { queue: self, seq }
    }

    fn advance(st: &mut State) {
        st.serving += 1;
        while st.abandoned.remove(&st.serving) {
            st.serving += 1;
        }
        for w in st.waiting.drain(..) {
            w.wake();
        }
    }

    fn release(&self, seq: u64) {
        let mut st = self.lock();
        if st.serving == seq {
            Self::advance(&mut st);
        } else if st.serving < seq {
            st.abandoned.insert(seq);
        }
    }
}

/// A place in a [`Queue`].
pub struct Ticket {
    queue: &'static Queue,
    seq: u64,
}

impl Ticket {
    /// Runs `fut` in its turn. `hold`: keep the turn until `fut` finishes (a channel that blocks
    /// the JS thread in Electron); otherwise it is given up the first time `fut` waits.
    pub fn run<F: Future>(self, hold: bool, fut: F) -> InTurn<F> {
        InTurn { ticket: Some(self), started: false, hold, inner: Box::pin(fut) }
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        self.queue.release(self.seq);
    }
}

/// Future returned by [`Ticket::run`].
pub struct InTurn<F: Future> {
    /// `Some` until the turn is given up
    ticket: Option<Ticket>,
    started: bool,
    hold: bool,
    inner: Pin<Box<F>>,
}

impl<F: Future> Future for InTurn<F> {
    type Output = F::Output;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<F::Output> {
        let this = self.get_mut();
        if !this.started {
            if let Some(t) = &this.ticket {
                let mut st = t.queue.lock();
                if st.serving != t.seq {
                    st.waiting.push(cx.waker().clone());
                    return Poll::Pending;
                }
            }
            this.started = true;
        }
        let out = this.inner.as_mut().poll(cx);
        if out.is_ready() || !this.hold {
            // dropping the ticket gives the turn to the next call
            this.ticket = None;
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn leak() -> &'static Queue {
        Box::leak(Box::new(Queue::new()))
    }

    #[test]
    fn calls_run_in_ticket_order_whatever_order_they_start_in() {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(4).enable_all().build().unwrap();
        for round in 0..30 {
            let q = leak();
            let log = Arc::new(Mutex::new(Vec::new()));
            let tickets: Vec<Ticket> = (0..12).map(|_| q.ticket()).collect();
            let mut handles = Vec::new();
            // spawned last-first, some after a delay
            for (i, t) in tickets.into_iter().enumerate().rev() {
                let log = log.clone();
                handles.push(rt.spawn(t.run(false, async move {
                    if (i + round) % 3 == 0 {
                        tokio::task::yield_now().await; // gives the turn up here
                    }
                    log.lock().unwrap().push(i);
                })));
            }
            rt.block_on(async {
                for h in handles {
                    h.await.unwrap();
                }
            });
            let log = log.lock().unwrap().clone();
            // the synchronous parts run in order; a call that yielded finishes later
            let sync_first: Vec<usize> = (0..12).filter(|i| (i + round) % 3 != 0).collect();
            let seen: Vec<usize> = log.iter().copied().filter(|i| (i + round) % 3 != 0).collect();
            assert_eq!(seen, sync_first, "round {round}: {log:?}");
        }
    }

    #[test]
    fn a_held_turn_waits_for_the_end_and_dropped_tickets_do_not_stall() {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        let q = leak();
        let log = Arc::new(Mutex::new(Vec::new()));
        let (a, b, c, d) = (q.ticket(), q.ticket(), q.ticket(), q.ticket());
        drop(c); // never polled (e.g. the call failed before it ran)
        let l = log.clone();
        let hd = rt.spawn(d.run(false, async move { l.lock().unwrap().push("d") }));
        let l = log.clone();
        let hb = rt.spawn(b.run(false, async move { l.lock().unwrap().push("b") }));
        let l = log.clone();
        let ha = rt.spawn(a.run(true, async move {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            l.lock().unwrap().push("a");
        }));
        rt.block_on(async {
            ha.await.unwrap();
            hb.await.unwrap();
            hd.await.unwrap();
        });
        assert_eq!(*log.lock().unwrap(), ["a", "b", "d"]);
    }
}
