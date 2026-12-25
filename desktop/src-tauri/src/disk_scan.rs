//! Native disk space scanner: the same walk and the same result as `rog_monitor.disk_usage`
//! (Python), so the renderer and the trash rules see no difference, but several folders are
//! listed at once. The walk itself stays in one thread and in the same order as the Python
//! scanner; a few worker threads only read ahead the folders it is about to enter (opening a
//! folder and `lstat`-ing its entries is where a cold scan spends its time), so a disk is read
//! with many requests in flight, like WizTree.
//!
//! Rules kept from the Python scanner: allocated sizes (`st_blocks * 512`), symlinks are never
//! followed, hard links are counted once, the walk stays on the starting filesystem (except
//! right under a mount folder such as /run/media/<user>), /proc, /sys, /dev and /run are
//! skipped (but /run/media is a real disk), permission errors are counted, and a time budget,
//! an entry budget and a cancel flag stop it early with a partial tree.

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet, VecDeque};
use std::io;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Instant;

use serde_json::{json, Map, Value};

use crate::disk_usage::is_virtual;

pub const SCHEMA: u64 = 1;
pub const DEFAULT_TOP_N: usize = 20;
pub const DEFAULT_MAX_DEPTH: usize = 12;
pub const DEFAULT_MAX_NODES: usize = 20_000;
pub const DEFAULT_MAX_SECONDS: f64 = 120.0;
pub const DEFAULT_MAX_ENTRIES: u64 = 5_000_000;
const TOP_FILES: usize = 50;
const TOP_EXTENSIONS: usize = 30;
/// Entries listed inside all the "other" nodes of one scan.
const OTHER_ITEMS_MAX: usize = 300_000;
/// Their JSON, the same limit as the Python scanner, so both list the same.
const OTHER_ITEMS_BYTES: usize = 27_000_000;
/// A longer list stops once OTHER_EXPLAINED % of its folder has a name.
const OTHER_ITEMS_MIN: usize = 200;
const OTHER_EXPLAINED: u64 = 95;
const MAX_SAMPLES: usize = 20;
const CHECK_EVERY: u64 = 256;
const PROGRESS_INTERVAL_S: f64 = 0.25;
/// Sibling folders listed ahead of the walk, per open folder.
const READ_AHEAD: usize = 32;
const WORKERS: usize = 8;

const MOUNT_CONTAINERS: [&str; 3] = ["/run/media", "/media", "/mnt"];
const USER_MOUNT_CONTAINERS: [&str; 2] = ["/run/media", "/media"];

#[derive(Clone, Copy)]
pub struct Limits {
    pub top_n: usize,
    pub max_depth: usize,
    pub max_nodes: usize,
    pub max_seconds: f64,
    pub max_entries: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            top_n: DEFAULT_TOP_N,
            max_depth: DEFAULT_MAX_DEPTH,
            max_nodes: DEFAULT_MAX_NODES,
            max_seconds: DEFAULT_MAX_SECONDS,
            max_entries: DEFAULT_MAX_ENTRIES,
        }
    }
}

/// The root cannot be scanned: the same reason codes as the Python scanner.
#[derive(Debug)]
pub struct ScanError {
    pub reason: &'static str,
    pub err: String,
}

pub fn extension_of(name: &str) -> String {
    let chars: Vec<char> = name.chars().collect();
    let Some(dot) = chars.iter().rposition(|c| *c == '.') else { return String::new() };
    if dot == 0 || dot == chars.len() - 1 {
        return String::new();
    }
    let ext: String = chars[dot + 1..].iter().collect::<String>().to_lowercase();
    if ext.chars().count() > 10 || !ext.chars().all(char::is_alphanumeric) {
        return String::new();
    }
    ext
}

fn parent_of(path: &str) -> &str {
    match path.rfind('/') {
        Some(0) => "/",
        Some(i) => &path[..i],
        None => "",
    }
}

/// /run/media, /media, /mnt and the per-user folders /run/media/<user>, /media/<user>.
pub fn is_mount_container(path: &str) -> bool {
    MOUNT_CONTAINERS.contains(&path) || (path != "/" && USER_MOUNT_CONTAINERS.contains(&parent_of(path)))
}

fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

#[derive(Clone, Copy)]
struct Meta {
    is_dir: bool,
    dev: u64,
    ino: u64,
    nlink: u64,
    size: u64,
    uid: u32,
}

impl Meta {
    #[cfg(unix)]
    fn of(m: &std::fs::Metadata) -> Meta {
        // st_blocks counts 512-byte units on Linux and macOS: the bytes really used on disk
        let size = m.blocks().saturating_mul(512);
        Meta { is_dir: m.is_dir(), dev: m.dev(), ino: m.ino(), nlink: m.nlink(), size, uid: m.uid() }
    }

    /// Windows: the logical size, one device, no inode (hard links count once per name).
    #[cfg(windows)]
    fn of(m: &std::fs::Metadata) -> Meta {
        Meta { is_dir: m.is_dir(), dev: 0, ino: 0, nlink: 1, size: m.len(), uid: crate::platform::uid() }
    }
}

struct Row {
    name: String,
    path: String,
    is_dir: bool,
    meta: Result<Meta, io::Error>,
}

/// One folder listing, in readdir order: `(rows, error)`; rows is None when it could not be opened.
type Listing = (Option<Vec<Row>>, Option<io::Error>);

fn list_dir(path: &str) -> Listing {
    let it = match std::fs::read_dir(path) {
        Ok(it) => it,
        Err(e) => return (None, Some(e)),
    };
    let mut rows = Vec::new();
    for entry in it {
        let entry = match entry {
            Ok(e) => e,
            Err(e) => return (Some(rows), Some(e)),
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        let full = join(path, &name);
        // d_type when the filesystem gives it (no extra system call), like DirEntry.is_dir()
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let meta = std::fs::symlink_metadata(entry.path()).map(|m| Meta::of(&m));
        rows.push(Row { name, path: full, is_dir, meta });
    }
    (Some(rows), None)
}

/* ------------------------------------------------------------------ read-ahead */
enum Slot {
    Queued,
    Running,
    Done(Listing),
}

#[derive(Default)]
struct AheadState {
    queue: VecDeque<String>,
    slots: HashMap<String, Slot>,
    stop: bool,
}

#[derive(Default)]
struct Ahead {
    state: Mutex<AheadState>,
    work: Condvar,
    done: Condvar,
}

impl Ahead {
    fn worker(self: Arc<Self>) {
        lower_priority();
        loop {
            let path = {
                let mut st = self.state.lock().unwrap();
                loop {
                    if st.stop {
                        return;
                    }
                    if let Some(p) = st.queue.pop_front() {
                        st.slots.insert(p.clone(), Slot::Running);
                        break p;
                    }
                    st = self.work.wait(st).unwrap();
                }
            };
            let listing = list_dir(&path);
            let mut st = self.state.lock().unwrap();
            if st.stop {
                return;
            }
            st.slots.insert(path, Slot::Done(listing));
            drop(st);
            self.done.notify_one(); // only the walk waits here
        }
    }

    fn submit(&self, paths: impl Iterator<Item = String>) {
        let mut st = self.state.lock().unwrap();
        let mut added = 0;
        for p in paths {
            if !st.slots.contains_key(&p) {
                st.slots.insert(p.clone(), Slot::Queued);
                st.queue.push_back(p);
                added += 1;
            }
        }
        drop(st);
        for _ in 0..added {
            self.work.notify_one(); // one sleeping worker per new folder, not all of them
        }
    }

    /// The listing of `path`: from a worker when it already has it (or is reading it), otherwise
    /// read here (a folder still waiting in the queue is taken out of it).
    fn take(&self, path: &str) -> Listing {
        let mut st = self.state.lock().unwrap();
        loop {
            match st.slots.remove(path) {
                Some(Slot::Done(l)) => return l,
                Some(Slot::Running) => {
                    st.slots.insert(path.to_string(), Slot::Running);
                    st = self.done.wait(st).unwrap();
                }
                Some(Slot::Queued) => {
                    if let Some(i) = st.queue.iter().position(|p| p == path) {
                        st.queue.remove(i);
                    }
                    drop(st);
                    return list_dir(path);
                }
                None => {
                    drop(st);
                    return list_dir(path);
                }
            }
        }
    }

    fn stop(&self) {
        let mut st = self.state.lock().unwrap();
        st.stop = true;
        st.queue.clear();
        st.slots.clear();
        drop(st);
        self.work.notify_all();
        self.done.notify_all();
    }
}

/// The scan yields the CPU to everything else (telemetry stream included), like `nice 10`.
pub fn lower_priority() {
    #[cfg(target_os = "linux")]
    // SAFETY: setpriority on this thread's own id; a failure only leaves the default priority.
    unsafe {
        let tid = libc::syscall(libc::SYS_gettid) as libc::id_t;
        libc::setpriority(libc::PRIO_PROCESS, tid, 10);
    }
}

/* ------------------------------------------------------------------ walk */
type Pending = (String, u64, bool, u64); // name, own size, own size is mine, st_dev

struct Frame {
    path: String,
    name: String,
    depth: usize,
    dev: u64,
    pending: Option<Vec<Pending>>,
    own: u64,
    own_mine: u64,
    files: u64,
    files_mine: u64,
    dirs: u64,
    dirs_mine: u64,
    heap: BinaryHeap<Reverse<(u64, u64, String, bool)>>,
    other_size: u64,
    other_mine: u64,
    other_count: u64,
    children: Vec<Value>,
    total_files: u64,
    total_dirs: u64,
}

impl Frame {
    fn new(path: String, name: String, depth: usize, own: u64, own_mine: bool, dev: u64) -> Frame {
        Frame {
            path,
            name,
            depth,
            dev,
            pending: None,
            own,
            own_mine: if own_mine { own } else { 0 },
            files: 0,
            files_mine: 0,
            dirs: 0,
            dirs_mine: 0,
            heap: BinaryHeap::new(),
            other_size: 0,
            other_mine: 0,
            other_count: 0,
            children: Vec::new(),
            total_files: 0,
            total_dirs: 0,
        }
    }
}

pub struct Scanner<'a> {
    limits: Limits,
    cancel: Arc<AtomicBool>,
    progress: Option<&'a dyn Fn(Value)>,
    uid: u32,
    workers: usize,
    ahead: Option<Arc<Ahead>>,
    entries: u64,
    bytes: u64,
    mine_bytes: u64,
    files: u64,
    dirs: u64,
    errors_permission: u64,
    errors_other: u64,
    error_samples: Vec<Value>,
    skipped_mounts: Vec<String>,
    skipped_mount_count: u64,
    skipped_virtual: Vec<String>,
    hardlinks_skipped: u64,
    seen_inodes: HashSet<(u64, u64)>,
    top_files: BinaryHeap<Reverse<(u64, u64, String, bool)>>,
    ext: HashMap<String, (u64, u64)>,
    /// Min-heap of (folder size, id of its "other" node, bytes): the lists of the smallest folders leave first.
    lists: BinaryHeap<Reverse<(u64, u64, usize)>>,
    items: HashMap<u64, Vec<Value>>,
    listed: usize,
    listed_bytes: usize,
    others: u64,
    seq: u64,
    stop: Option<&'static str>,
    started: Instant,
    last_progress: f64,
    current: String,
    cross_mounts: bool,
}

impl<'a> Scanner<'a> {
    pub fn new(limits: Limits, cancel: Arc<AtomicBool>, progress: Option<&'a dyn Fn(Value)>) -> Self {
        Scanner {
            limits,
            cancel,
            progress,
            uid: crate::platform::uid(),
            workers: WORKERS,
            ahead: None,
            entries: 0,
            bytes: 0,
            mine_bytes: 0,
            files: 0,
            dirs: 0,
            errors_permission: 0,
            errors_other: 0,
            error_samples: Vec::new(),
            skipped_mounts: Vec::new(),
            skipped_mount_count: 0,
            skipped_virtual: Vec::new(),
            hardlinks_skipped: 0,
            seen_inodes: HashSet::new(),
            top_files: BinaryHeap::new(),
            ext: HashMap::new(),
            lists: BinaryHeap::new(),
            items: HashMap::new(),
            listed: 0,
            listed_bytes: 0,
            others: 0,
            seq: 0,
            stop: None,
            started: Instant::now(),
            last_progress: 0.0,
            current: String::new(),
            cross_mounts: false,
        }
    }

    /// 0 = no worker threads (everything read in the walk's own thread).
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn workers(mut self, n: usize) -> Self {
        self.workers = n;
        self
    }

    fn elapsed(&self) -> f64 {
        self.started.elapsed().as_secs_f64()
    }

    fn error(&mut self, e: &io::Error, path: &str) {
        let kind = if e.kind() == io::ErrorKind::PermissionDenied { "permission" } else { "other" };
        if kind == "permission" {
            self.errors_permission += 1
        } else {
            self.errors_other += 1
        }
        if self.error_samples.len() < MAX_SAMPLES {
            self.error_samples.push(json!({"path": path, "kind": kind, "errno": e.raw_os_error()}));
        }
    }

    fn progress_payload(&self, elapsed: f64) -> Value {
        json!({
            "type": "progress", "entries": self.entries, "bytes": self.bytes,
            "files": self.files, "dirs": self.dirs,
            "errors": self.errors_permission + self.errors_other,
            "elapsed_s": (elapsed * 100.0).round() / 100.0, "current": self.current,
        })
    }

    /// True when the walk must stop (budget or cancel); emits progress when due.
    fn check_budget(&mut self) -> bool {
        if self.stop.is_some() {
            return true;
        }
        let now = self.elapsed();
        if self.cancel.load(Ordering::Relaxed) {
            self.stop = Some("cancelled");
        } else if now >= self.limits.max_seconds {
            self.stop = Some("time");
        } else if self.entries >= self.limits.max_entries {
            self.stop = Some("entries");
        }
        if let Some(p) = self.progress {
            if now - self.last_progress >= PROGRESS_INTERVAL_S {
                self.last_progress = now;
                p(self.progress_payload(now));
            }
        }
        self.stop.is_some()
    }

    fn add_file(&mut self, frame: &mut Frame, name: &str, full: &str, m: &Meta) {
        if m.nlink > 1 && !m.is_dir && !self.seen_inodes.insert((m.dev, m.ino)) {
            self.hardlinks_skipped += 1;
            return; // hard link already counted (like du)
        }
        let size = m.size;
        let mine = m.uid == self.uid;
        self.files += 1;
        self.bytes += size;
        frame.files += size;
        frame.total_files += 1;
        if mine {
            self.mine_bytes += size;
            frame.files_mine += size;
        }
        self.seq += 1;
        let item = (size, self.seq, name.to_string(), mine);
        if frame.heap.len() < self.limits.top_n + OTHER_ITEMS_MAX {
            frame.heap.push(Reverse(item));
        } else if size > frame.heap.peek().map(|r| r.0 .0).unwrap_or(0) {
            let Reverse(out) = frame.heap.pop().unwrap();
            frame.heap.push(Reverse(item));
            frame.other_size += out.0;
            if out.3 {
                frame.other_mine += out.0;
            }
            frame.other_count += 1;
        } else {
            frame.other_size += size;
            if mine {
                frame.other_mine += size;
            }
            frame.other_count += 1;
        }
        let top = (size, self.seq, full.to_string(), mine);
        if self.top_files.len() < TOP_FILES {
            self.top_files.push(Reverse(top));
        } else if size > self.top_files.peek().map(|r| r.0 .0).unwrap_or(0) {
            self.top_files.pop();
            self.top_files.push(Reverse(top));
        }
        let slot = self.ext.entry(extension_of(name)).or_insert((0, 0));
        slot.0 += size;
        slot.1 += 1;
    }

    fn read_dir(&mut self, frame: &mut Frame) {
        let mut pending: Vec<Pending> = Vec::new();
        let (rows, failure) = match &self.ahead {
            Some(a) => a.take(&frame.path),
            None => list_dir(&frame.path),
        };
        let Some(rows) = rows else {
            if let Some(e) = failure {
                self.error(&e, &frame.path.clone());
            }
            frame.pending = Some(pending);
            return;
        };
        let cross_here = self.cross_mounts && is_mount_container(&frame.path);
        let mut stopped = false;
        for row in rows {
            self.entries += 1;
            if self.entries % CHECK_EVERY == 0 && self.check_budget() {
                stopped = true;
                break;
            }
            let m = match row.meta {
                Ok(m) => m,
                Err(e) => {
                    self.error(&e, &row.path);
                    continue;
                }
            };
            if row.is_dir && m.is_dir {
                if m.dev != frame.dev && !cross_here {
                    self.skipped_mount_count += 1;
                    if self.skipped_mounts.len() < MAX_SAMPLES {
                        self.skipped_mounts.push(row.path);
                    }
                    continue;
                }
                if is_virtual(&row.path) {
                    if self.skipped_virtual.len() < MAX_SAMPLES {
                        self.skipped_virtual.push(row.path);
                    }
                    continue;
                }
                pending.push((row.name, m.size, m.uid == self.uid, m.dev));
            } else {
                self.add_file(frame, &row.name, &row.path, &m);
            }
        }
        if !stopped {
            if let Some(e) = failure {
                self.error(&e, &frame.path.clone());
            }
        }
        frame.pending = Some(pending);
    }

    fn read_ahead(&self, frame: &Frame) {
        let (Some(a), Some(pending)) = (&self.ahead, &frame.pending) else { return };
        let start = pending.len().saturating_sub(READ_AHEAD);
        // the walk takes the last one first
        a.submit(pending[start..].iter().rev().map(|p| join(&frame.path, &p.0)));
    }

    /// Lists the grouped entries of a folder, the biggest first, until 95 % of it has a name.
    fn list(&mut self, rest: Vec<Value>, total: u64, mut named: u64) {
        let mut items = Vec::new();
        let mut weight = 0;
        for n in rest.into_iter().take(OTHER_ITEMS_MAX) {
            if items.len() >= OTHER_ITEMS_MIN && named * 100 >= total * OTHER_EXPLAINED {
                break;
            }
            // room for the lists of the folders above it
            if weight + listed_bytes(&n) > OTHER_ITEMS_BYTES * 9 / 10 {
                break;
            }
            named += n["size"].as_u64().unwrap_or(0);
            weight += listed_bytes(&n);
            items.push(n);
        }
        self.listed += items.len();
        self.listed_bytes += weight;
        self.items.insert(self.others, items);
        self.lists.push(Reverse((total, self.others, weight)));
        while self.listed > OTHER_ITEMS_MAX || self.listed_bytes > OTHER_ITEMS_BYTES {
            let Some(Reverse((_, id, weight))) = self.lists.pop() else { break };
            self.listed -= self.items.remove(&id).map_or(0, |list| list.len());
            self.listed_bytes -= weight;
        }
    }

    /// A finished frame becomes a node: top-N children + one 'other' node.
    fn finish(&mut self, frame: Frame) -> Value {
        let total = frame.own + frame.files + frame.dirs;
        let mut node = Map::new();
        node.insert("name".into(), json!(frame.name));
        node.insert("size".into(), json!(total));
        node.insert("kind".into(), json!("dir"));
        node.insert("mine".into(), json!(frame.own_mine + frame.files_mine + frame.dirs_mine));
        node.insert("files".into(), json!(frame.total_files));
        node.insert("dirs".into(), json!(frame.total_dirs));
        if frame.depth >= self.limits.max_depth {
            node.insert("truncated".into(), json!(true));
            node.insert("children".into(), json!([]));
            return Value::Object(node);
        }
        let mut candidates: Vec<Value> = frame.children;
        for Reverse((size, _seq, name, mine)) in frame.heap.into_vec() {
            candidates.push(json!({"name": name, "size": size, "kind": "file", "mine": if mine { size } else { 0 }}));
        }
        let size_of = |n: &Value| n["size"].as_u64().unwrap_or(0);
        candidates.sort_by(|a, b| size_of(b).cmp(&size_of(a)).then_with(|| a["name"].as_str().cmp(&b["name"].as_str())));
        let rest = candidates.split_off(candidates.len().min(self.limits.top_n));
        let mut keep = candidates;
        let other_size = frame.other_size + rest.iter().map(size_of).sum::<u64>();
        let other_mine = frame.other_mine + rest.iter().map(|n| n["mine"].as_u64().unwrap_or(0)).sum::<u64>();
        let other_count = frame.other_count
            + rest.iter().map(|n| if n["kind"] == "file" { 1 } else { n["files"].as_u64().unwrap_or(0) + n["dirs"].as_u64().unwrap_or(0) + 1 }).sum::<u64>();
        if other_size > 0 || other_count > 0 {
            self.others += 1;
            // "id" only ties the listed entries to this node; attach_items removes it
            keep.push(json!({"name": "", "size": other_size, "kind": "other", "count": other_count, "mine": other_mine, "id": self.others}));
            self.list(rest, total, total.saturating_sub(other_size));
        }
        node.insert("children".into(), Value::Array(keep));
        Value::Object(node)
    }

    pub fn scan(mut self, root: &Path) -> Result<Value, ScanError> {
        let root = std::fs::canonicalize(root)
            .map_err(|e| ScanError { reason: if e.kind() == io::ErrorKind::NotFound { "missing" } else { "unreadable" }, err: e.to_string() })?;
        let root = root.to_string_lossy().into_owned();
        let st = std::fs::symlink_metadata(&root)
            .map_err(|e| ScanError { reason: if e.kind() == io::ErrorKind::NotFound { "missing" } else { "unreadable" }, err: e.to_string() })?;
        if !st.is_dir() {
            return Err(ScanError { reason: "not_directory", err: root });
        }
        if is_virtual(&root) {
            return Err(ScanError { reason: "virtual_fs", err: root });
        }
        let m = Meta::of(&st);
        self.cross_mounts = is_mount_container(&root);
        self.started = Instant::now();
        self.last_progress = 0.0;
        self.dirs = 1;
        let root_frame = Frame::new(root.clone(), root.clone(), 0, m.size, m.uid == self.uid, m.dev);
        self.bytes += root_frame.own;
        self.mine_bytes += root_frame.own_mine;
        let mut threads = Vec::new();
        if self.workers > 0 {
            let ahead = Arc::new(Ahead::default());
            for _ in 0..self.workers {
                let a = ahead.clone();
                if let Ok(h) = std::thread::Builder::new().name("du-read".into()).spawn(move || a.worker()) {
                    threads.push(h);
                }
            }
            self.ahead = Some(ahead);
        }
        let tree = self.walk(root_frame);
        if let Some(a) = self.ahead.take() {
            a.stop();
        }
        for h in threads {
            let _ = h.join();
        }
        let elapsed = self.elapsed();
        if let Some(p) = self.progress {
            p(self.progress_payload(elapsed));
        }
        let mut tree = tree;
        attach_items(&mut tree, &mut self.items);
        prune_tree(&mut tree, self.limits.max_nodes);
        Ok(self.result(root, tree, elapsed))
    }

    fn walk(&mut self, root_frame: Frame) -> Value {
        let mut stack = vec![root_frame];
        loop {
            let top = stack.len() - 1;
            if stack[top].pending.is_none() && self.stop.is_none() {
                self.current = stack[top].path.clone();
                let mut frame = stack.pop().unwrap();
                self.read_dir(&mut frame);
                self.read_ahead(&frame);
                stack.push(frame);
            }
            let has_pending = stack[top].pending.as_ref().is_some_and(|p| !p.is_empty());
            if has_pending && self.stop.is_none() && !self.check_budget() {
                let frame = &mut stack[top];
                let (name, own, own_mine, dev) = frame.pending.as_mut().unwrap().pop().unwrap();
                let child = Frame::new(join(&frame.path, &name), name, frame.depth + 1, own, own_mine, dev);
                self.read_ahead(&stack[top]);
                self.dirs += 1;
                self.bytes += child.own;
                self.mine_bytes += child.own_mine;
                stack.push(child);
                continue;
            }
            // folder finished (or stopped): close it and move the node up to the parent
            let frame = stack.pop().unwrap();
            let node = self.finish(frame);
            let Some(parent) = stack.last_mut() else { return node };
            parent.dirs += node["size"].as_u64().unwrap_or(0);
            parent.dirs_mine += node["mine"].as_u64().unwrap_or(0);
            parent.total_files += node["files"].as_u64().unwrap_or(0);
            parent.total_dirs += node["dirs"].as_u64().unwrap_or(0) + 1;
            parent.children.push(node);
        }
    }

    fn result(self, root: String, tree: Value, elapsed: f64) -> Value {
        let mut top: Vec<(u64, u64, String, bool)> = self.top_files.into_iter().map(|r| r.0).collect();
        top.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.2.cmp(&b.2)));
        let mut exts: Vec<(String, (u64, u64))> = self.ext.into_iter().collect();
        exts.sort_by(|a, b| b.1 .0.cmp(&a.1 .0).then_with(|| a.0.cmp(&b.0)));
        let rest = exts.split_off(exts.len().min(TOP_EXTENSIONS));
        json!({
            "type": "result", "schema": SCHEMA, "ok": true, "root": root,
            "total_bytes": tree["size"], "mine_bytes": tree["mine"],
            "entries": self.entries, "files": self.files,
            "dirs": self.dirs, "elapsed_s": (elapsed * 1000.0).round() / 1000.0,
            "partial": self.stop.is_some(), "stop_reason": self.stop,
            "errors": {"permission": self.errors_permission, "other": self.errors_other},
            "error_samples": self.error_samples,
            "skipped": {"mounts": self.skipped_mounts, "mount_count": self.skipped_mount_count,
                        "virtual": self.skipped_virtual},
            "hardlinks_skipped": self.hardlinks_skipped, "links_skipped": 0,
            "top_n": self.limits.top_n,
            "tree": tree,
            "top_files": top.iter().map(|(s, _q, p, m)| json!({"path": p, "size": s, "mine": m})).collect::<Vec<_>>(),
            "extensions": exts.iter().map(|(k, v)| json!({"ext": k, "bytes": v.0, "count": v.1})).collect::<Vec<_>>(),
            "extensions_other": {"bytes": rest.iter().map(|r| r.1 .0).sum::<u64>(),
                                 "count": rest.iter().map(|r| r.1 .1).sum::<u64>(), "kinds": rest.len()},
        })
    }
}

/// Where a node is: the key and the index of every step from the root.
type NodePath = Vec<(&'static str, usize)>;

/// About what a listed entry weighs in the JSON result: its name plus its fixed fields.
fn listed_bytes(node: &Value) -> usize {
    node["name"].as_str().map_or(0, str::len) + if node["kind"] == "file" { 64 } else { 128 }
}

/// Puts into every "other" node the entries it lists.
fn attach_items(node: &mut Value, items: &mut HashMap<u64, Vec<Value>>) {
    let Some(map) = node.as_object_mut() else { return };
    if let Some(id) = map.remove("id").and_then(|v| v.as_u64()) {
        if let Some(list) = items.remove(&id) {
            map.insert("items".into(), Value::Array(list));
        }
    }
    for key in ["children", "items"] {
        if let Some(below) = map.get_mut(key).and_then(Value::as_array_mut) {
            for child in below {
                attach_items(child, items);
            }
        }
    }
}

/// Keep at most `max_nodes` nodes, expanding the biggest folders first. A folder keeps all of its
/// (already top-N) children or none of them (`collapsed: true`). The folders listed inside "other"
/// are expanded the same way (the scanner bounds that list). Returns the number of nodes kept.
pub fn prune_tree(tree: &mut Value, max_nodes: usize) -> usize {
    let mut count = 1usize;
    let mut seq = 0u64;
    // (size, Reverse(seq)) max-heap = Python's min-heap on (-size, seq); the node is found by its index path
    let mut heap: BinaryHeap<(u64, Reverse<u64>, NodePath)> = BinaryHeap::new();
    heap.push((tree["size"].as_u64().unwrap_or(0), Reverse(0), Vec::new()));
    while let Some((_size, _seq, path)) = heap.pop() {
        let mut node = &mut *tree;
        for (key, i) in &path {
            node = &mut node[*key][*i];
        }
        let kids = node["children"].as_array().map(|a| a.len()).unwrap_or(0);
        if kids == 0 {
            continue;
        }
        if count + kids > max_nodes {
            node["children"] = json!([]);
            node["collapsed"] = json!(true);
            continue;
        }
        count += kids;
        let mut offer = |node: &Value, p: NodePath| {
            let has_kids = node["children"].as_array().is_some_and(|a| !a.is_empty());
            if node["kind"] == "dir" && has_kids {
                seq += 1;
                heap.push((node["size"].as_u64().unwrap_or(0), Reverse(seq), p));
            }
        };
        for (i, kid) in node["children"].as_array().unwrap().iter().enumerate() {
            let mut p = path.clone();
            p.push(("children", i));
            if kid["kind"] != "other" {
                offer(kid, p);
                continue;
            }
            for (j, item) in kid["items"].as_array().into_iter().flatten().enumerate() {
                let mut q = p.clone();
                q.push(("items", j));
                offer(item, q);
            }
        }
    }
    count
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tree_dir() -> tempdir::Dir {
        let d = tempdir::Dir::new();
        fs::write(d.path().join("big.bin"), vec![b'x'; 200_000]).unwrap();
        fs::create_dir_all(d.path().join("docs/deep")).unwrap();
        fs::create_dir_all(d.path().join("empty")).unwrap();
        fs::write(d.path().join("docs/a.txt"), vec![b'x'; 5000]).unwrap();
        fs::write(d.path().join("docs/B.TXT"), vec![b'x'; 9000]).unwrap();
        fs::write(d.path().join("docs/deep/c.dat"), vec![b'x'; 70_000]).unwrap();
        d
    }

    mod tempdir {
        use std::path::{Path, PathBuf};
        pub struct Dir(PathBuf);
        impl Dir {
            pub fn new() -> Dir {
                use std::sync::atomic::{AtomicU64, Ordering};
                static N: AtomicU64 = AtomicU64::new(0);
                let p = std::env::temp_dir().join(format!("rog-du-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
                std::fs::create_dir_all(&p).unwrap();
                Dir(p)
            }
            pub fn path(&self) -> &Path {
                &self.0
            }
        }
        impl Drop for Dir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
    }

    fn run(root: &Path, workers: usize, limits: Limits) -> Value {
        Scanner::new(limits, Arc::new(AtomicBool::new(false)), None).workers(workers).scan(root).unwrap()
    }

    #[cfg(unix)]
    fn find<'v>(node: &'v Value, name: &str) -> Option<&'v Value> {
        node["children"].as_array()?.iter().find(|c| c["name"] == name)
    }

    #[test]
    fn extension_rules() {
        assert_eq!(extension_of("a.TXT"), "txt");
        assert_eq!(extension_of("archive.tar.gz"), "gz");
        for n in [".bashrc", "noext", "trailing.", "weird.ext-with-dash", "x.aaaaaaaaaaa"] {
            assert_eq!(extension_of(n), "", "{n}");
        }
    }

    #[test]
    fn mount_containers() {
        for p in ["/run/media", "/run/media/me", "/media", "/media/me", "/mnt"] {
            assert!(is_mount_container(p), "{p}");
        }
        for p in ["/", "/home", "/mnt/disk", "/run/media/me/Data", "/run"] {
            assert!(!is_mount_container(p), "{p}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn sizes_counts_and_order() {
        let d = tree_dir();
        let r = run(d.path(), 0, Limits::default());
        let mut expected = 0u64;
        fn walk(p: &Path, acc: &mut u64) {
            *acc += fs::symlink_metadata(p).unwrap().blocks() * 512;
            if p.is_dir() {
                for e in fs::read_dir(p).unwrap() {
                    walk(&e.unwrap().path(), acc);
                }
            }
        }
        walk(d.path(), &mut expected);
        assert_eq!(r["total_bytes"], json!(expected));
        assert_eq!(r["files"], json!(4));
        assert_eq!(r["dirs"], json!(4));
        assert_eq!(r["partial"], json!(false));
        let docs = find(&r["tree"], "docs").unwrap();
        assert_eq!(docs["files"], json!(3));
        assert_eq!(docs["dirs"], json!(1));
        assert_eq!(r["tree"]["children"][0]["name"], json!("big.bin"));
        assert!(r["top_files"][0]["path"].as_str().unwrap().ends_with("/big.bin"));
        let txt = r["extensions"].as_array().unwrap().iter().find(|e| e["ext"] == "txt").unwrap();
        assert_eq!(txt["count"], json!(2));
    }

    #[test]
    fn worker_threads_give_the_same_result() {
        let d = tree_dir();
        for i in 0..40 {
            let sub = d.path().join(format!("many/d{i}"));
            fs::create_dir_all(&sub).unwrap();
            fs::write(sub.join(format!("f{i}.log")), vec![b'y'; 4096 * (i % 7 + 1)]).unwrap();
        }
        let mut a = run(d.path(), 0, Limits::default());
        let mut b = run(d.path(), 8, Limits::default());
        a["elapsed_s"] = json!(0);
        b["elapsed_s"] = json!(0);
        assert_eq!(a, b);
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_not_followed_and_hard_links_count_once() {
        let d = tree_dir();
        std::os::unix::fs::symlink(d.path(), d.path().join("docs/loop")).unwrap();
        fs::hard_link(d.path().join("big.bin"), d.path().join("docs/again.bin")).unwrap();
        let r = run(d.path(), 4, Limits::default());
        assert_eq!(r["hardlinks_skipped"], json!(1));
        let loop_node = find(find(&r["tree"], "docs").unwrap(), "loop").unwrap();
        assert_eq!(loop_node["kind"], json!("file"));
    }

    #[test]
    fn top_n_groups_the_rest_as_other() {
        let d = tempdir::Dir::new();
        for i in 0..5 {
            fs::write(d.path().join(format!("f{i}")), vec![b'z'; 4096 * (i + 1)]).unwrap();
        }
        let r = run(d.path(), 0, Limits { top_n: 2, ..Limits::default() });
        let kids = r["tree"]["children"].as_array().unwrap();
        assert_eq!(kids.len(), 3);
        assert_eq!(kids[0]["name"], json!("f4"));
        assert_eq!(kids[2]["kind"], json!("other"));
        assert_eq!(kids[2]["count"], json!(3));
        let listed: Vec<&str> = kids[2]["items"].as_array().unwrap().iter().map(|i| i["name"].as_str().unwrap()).collect();
        assert_eq!(listed, ["f2", "f1", "f0"]);
        assert!(kids[2].get("id").is_none());
    }

    #[test]
    fn a_long_list_stops_once_95_percent_has_a_name() {
        let d = tempdir::Dir::new();
        for i in 0..300 {
            fs::write(d.path().join(format!("f{i}")), [b'z'; 4096]).unwrap();
        }
        let r = run(d.path(), 0, Limits::default());
        let other = r["tree"]["children"].as_array().unwrap().last().unwrap();
        let items = other["items"].as_array().unwrap();
        let hidden = other["size"].as_u64().unwrap() - items.iter().map(|i| i["size"].as_u64().unwrap()).sum::<u64>();
        assert!(hidden * 100 <= r["tree"]["size"].as_u64().unwrap() * 5);
        assert!((OTHER_ITEMS_MIN..280).contains(&items.len()));
    }

    #[test]
    fn budgets_and_cancel_give_a_partial_tree() {
        let d = tree_dir();
        let r = run(d.path(), 0, Limits { max_entries: 1, ..Limits::default() });
        assert_eq!(r["partial"], json!(true));
        assert_eq!(r["stop_reason"], json!("entries"));
        let cancel = Arc::new(AtomicBool::new(true));
        let r = Scanner::new(Limits::default(), cancel, None).scan(d.path()).unwrap();
        assert_eq!(r["stop_reason"], json!("cancelled"));
        assert!(r["tree"].is_object());
    }

    #[test]
    fn root_errors() {
        let d = tree_dir();
        let e = Scanner::new(Limits::default(), Arc::new(AtomicBool::new(false)), None).scan(&d.path().join("nope")).unwrap_err();
        assert_eq!(e.reason, "missing");
        let e = Scanner::new(Limits::default(), Arc::new(AtomicBool::new(false)), None).scan(&d.path().join("big.bin")).unwrap_err();
        assert_eq!(e.reason, "not_directory");
        #[cfg(target_os = "linux")]
        {
            let e = Scanner::new(Limits::default(), Arc::new(AtomicBool::new(false)), None).scan(Path::new("/proc")).unwrap_err();
            assert_eq!(e.reason, "virtual_fs");
        }
    }

    #[test]
    fn prune_keeps_whole_levels() {
        let mut t = json!({"name": "r", "size": 10, "kind": "dir", "children": [
            {"name": "a", "size": 6, "kind": "dir", "children": [{"name": "x", "size": 3, "kind": "file"}, {"name": "y", "size": 3, "kind": "file"}]},
            {"name": "b", "size": 4, "kind": "dir", "children": [{"name": "z", "size": 4, "kind": "file"}]},
        ]});
        // a (the biggest) would need 2 more nodes: it collapses; b still fits
        assert_eq!(prune_tree(&mut t, 4), 4);
        assert_eq!(t["children"][0]["collapsed"], json!(true));
        assert_eq!(t["children"][0]["children"], json!([]));
        assert_eq!(t["children"][1]["children"][0]["name"], json!("z"));
    }

    /// Manual parity check against the Python scanner:
    /// DU_PARITY_ROOT=/usr DU_PARITY_OUT=/tmp/rust.json cargo test parity_dump -- --ignored
    #[test]
    #[ignore]
    fn parity_dump() {
        let root = std::env::var("DU_PARITY_ROOT").unwrap();
        let out = std::env::var("DU_PARITY_OUT").unwrap();
        let workers = std::env::var("DU_WORKERS").ok().and_then(|w| w.parse().ok()).unwrap_or(WORKERS);
        let t = Instant::now();
        let r = run(Path::new(&root), workers, Limits::default());
        eprintln!("entries {} in {:.2}s", r["entries"], t.elapsed().as_secs_f64());
        fs::write(out, serde_json::to_string(&r).unwrap()).unwrap();
    }
}
