//! What the Update button compares against and how it updates (port of desktop/update-plan.js).
//!
//! The app follows the repository's main branch (origin/HEAD, "master" on GitHub), not the
//! branch the local copy happens to track, so a clone left on an old feature branch is not
//! "already up to date" forever. A copy on another branch moves to the main branch only when
//! that loses nothing: no local changes to tracked files and every local commit already in it.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;

use crate::util::{run, RunOut};

pub const FALLBACK_BRANCH: &str = "master";

fn sv(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

struct Git<'a> {
    env: &'a HashMap<String, String>,
    cwd: &'a Path,
}

impl Git<'_> {
    async fn run(&self, args: &[&str], timeout_ms: u64) -> RunOut {
        run("git", &sv(args), timeout_ms, self.env, self.cwd).await
    }
}

fn valid_branch(name: &str) -> bool {
    !name.is_empty()
        && !name.contains("..")
        && !name.starts_with(['-', '/'])
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | '-'))
}

/// "origin/master" -> "master"; anything odd -> the fallback.
pub fn branch_from_ref(out: &str) -> String {
    match out.trim().strip_prefix("origin/") {
        Some(name) if valid_branch(name) => name.to_string(),
        _ => FALLBACK_BRANCH.to_string(),
    }
}

async fn main_branch(g: &Git<'_>) -> String {
    let args = ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"];
    let mut r = g.run(&args, 10000).await;
    if !r.ok || r.out.is_empty() {
        g.run(&["remote", "set-head", "origin", "--auto"], 30000).await;
        r = g.run(&args, 10000).await;
    }
    if r.ok {
        branch_from_ref(&r.out)
    } else {
        FALLBACK_BRANCH.to_string()
    }
}

async fn current_branch(g: &Git<'_>) -> String {
    let r = g.run(&["rev-parse", "--abbrev-ref", "HEAD"], 10000).await;
    if r.ok {
        r.out
    } else {
        String::new()
    }
}

fn fail(code: &str, err: String) -> Value {
    json!({"ok": false, "code": code, "err": err})
}

pub async fn check(env: &HashMap<String, String>, cwd: &Path) -> Value {
    let g = Git { env, cwd };
    let fetch = g.run(&["fetch", "--quiet", "origin"], 30000).await;
    if !fetch.ok {
        return json!({"ok": false, "err": if fetch.err.is_empty() { "git fetch failed".to_string() } else { fetch.err }});
    }
    let branch = main_branch(&g).await;
    let range = format!("HEAD..origin/{branch}");
    let current = current_branch(&g).await;
    let count = g.run(&["rev-list", "--count", &range], 10000).await;
    let log = g.run(&["log", "--oneline", &range, "-5"], 10000).await;
    let mut v = json!({"ok": count.ok, "behind": count.out.parse::<i64>().unwrap_or(0), "log": log.out,
                       "branch": branch, "current": current});
    if !count.ok {
        v["err"] = json!(count.err);
    }
    v
}

/// Ok(out of the fast-forward, branch, branch left or None) or the JSON error to return.
pub async fn apply(env: &HashMap<String, String>, cwd: &Path) -> Result<(String, String, Option<String>), Value> {
    let g = Git { env, cwd };
    let fetch = g.run(&["fetch", "--quiet", "origin"], 30000).await;
    if !fetch.ok {
        return Err(fetch.to_json());
    }
    let branch = main_branch(&g).await;
    let target = format!("origin/{branch}");
    let current = current_branch(&g).await;
    if current == branch {
        let ff = g.run(&["merge", "--ff-only", &target], 60000).await;
        return if ff.ok { Ok((ff.out, branch, None)) } else { Err(ff.to_json()) };
    }
    let shown = if current.is_empty() { "otra rama".to_string() } else { current.clone() };
    let dirty = g.run(&["status", "--porcelain", "--untracked-files=no"], 10000).await;
    if !dirty.ok {
        return Err(dirty.to_json());
    }
    if !dirty.out.is_empty() {
        return Err(fail(
            "local_changes",
            format!("Hay cambios locales en la rama {shown}; guárdalos o descártalos antes de pasar a {branch}. / Local changes on {shown}; commit or discard them before moving to {branch}."),
        ));
    }
    if !g.run(&["merge-base", "--is-ancestor", "HEAD", &target], 10000).await.ok {
        return Err(fail(
            "diverged",
            format!("La copia está en {shown} con commits que no están en {branch}; no se movió. / This copy is on {shown} with commits that are not in {branch}; it was left as is."),
        ));
    }
    let local_ref = format!("refs/heads/{branch}");
    let local = g.run(&["rev-parse", "--verify", "--quiet", &local_ref], 10000).await;
    if local.ok && !local.out.is_empty() && !g.run(&["merge-base", "--is-ancestor", &local_ref, &target], 10000).await.ok {
        return Err(fail(
            "diverged",
            format!("La rama local {branch} tiene commits que no están en GitHub; no se movió. / The local {branch} branch has commits that are not on GitHub; nothing was changed."),
        ));
    }
    let mut sw = g.run(&["checkout", "--quiet", &branch], 30000).await;
    if !sw.ok {
        sw = g.run(&["checkout", "--quiet", "-b", &branch, "--track", &target], 30000).await;
    }
    if !sw.ok {
        return Err(sw.to_json());
    }
    let ff = g.run(&["merge", "--ff-only", &target], 60000).await;
    if ff.ok {
        Ok((ff.out, branch, if current.is_empty() { None } else { Some(current) }))
    } else {
        Err(ff.to_json())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn env() -> HashMap<String, String> {
        let mut e: HashMap<String, String> = std::env::vars().collect();
        for (k, v) in [
            ("GIT_AUTHOR_NAME", "t"),
            ("GIT_AUTHOR_EMAIL", "t@t"),
            ("GIT_COMMITTER_NAME", "t"),
            ("GIT_COMMITTER_EMAIL", "t@t"),
            ("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" }),
            ("GIT_CONFIG_NOSYSTEM", "1"),
        ] {
            e.insert(k.into(), v.into());
        }
        e
    }

    fn git(env: &HashMap<String, String>, cwd: &Path, args: &[&str]) -> String {
        let out = Command::new("git").args(args).envs(env).current_dir(cwd).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn commit(env: &HashMap<String, String>, dir: &Path, file: &str) {
        std::fs::write(dir.join(file), file).unwrap();
        git(env, dir, &["add", file]);
        git(env, dir, &["commit", "-q", "-m", file]);
    }

    struct Tmp(std::path::PathBuf);
    impl Tmp {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// origin (default branch master) + a clone left on feat/v22, two commits behind master.
    fn setup(tag: &str) -> (Tmp, std::path::PathBuf, HashMap<String, String>) {
        let e = env();
        let tmp = Tmp(std::env::temp_dir().join(format!("rogupd-{tag}-{}", std::process::id())));
        let _ = std::fs::remove_dir_all(tmp.path());
        let work = tmp.path().join("work");
        std::fs::create_dir_all(&work).unwrap();
        git(&e, &work, &["init", "-q", "-b", "master"]);
        commit(&e, &work, "a");
        git(&e, &work, &["branch", "feat/v22"]);
        git(&e, tmp.path(), &["clone", "-q", "--bare", "work", "origin.git"]);
        git(&e, tmp.path(), &["clone", "-q", "origin.git", "clone"]);
        let clone = tmp.path().join("clone");
        git(&e, &clone, &["checkout", "-q", "feat/v22"]);
        git(&e, &work, &["remote", "add", "origin", "../origin.git"]);
        commit(&e, &work, "b");
        commit(&e, &work, "c");
        git(&e, &work, &["push", "-q", "origin", "master"]);
        (tmp, clone, e)
    }

    #[tokio::test]
    async fn an_old_branch_sees_the_main_branch_and_moves_to_it() {
        let (_tmp, clone, e) = setup("move");
        let c = check(&e, &clone).await;
        assert_eq!(c["behind"], 2);
        assert_eq!(c["branch"], "master");
        assert_eq!(c["current"], "feat/v22");
        let (_, branch, left) = apply(&e, &clone).await.unwrap();
        assert_eq!(branch, "master");
        assert_eq!(left.as_deref(), Some("feat/v22"));
        assert_eq!(git(&e, &clone, &["rev-parse", "HEAD"]), git(&e, &clone, &["rev-parse", "origin/master"]));
        assert_eq!(check(&e, &clone).await["behind"], 0);
    }

    #[tokio::test]
    async fn local_changes_and_local_commits_stop_the_move() {
        let (_tmp, clone, e) = setup("stop");
        std::fs::write(clone.join("a"), "mine").unwrap();
        assert_eq!(apply(&e, &clone).await.unwrap_err()["code"], "local_changes");
        git(&e, &clone, &["checkout", "-q", "--", "a"]);
        commit(&e, &clone, "mine");
        assert_eq!(apply(&e, &clone).await.unwrap_err()["code"], "diverged");
        assert_eq!(git(&e, &clone, &["rev-parse", "--abbrev-ref", "HEAD"]), "feat/v22");
    }

    #[test]
    fn odd_refs_fall_back() {
        assert_eq!(branch_from_ref("origin/master\n"), "master");
        assert_eq!(branch_from_ref("origin/main"), "main");
        assert_eq!(branch_from_ref("origin/../x"), FALLBACK_BRANCH);
        assert_eq!(branch_from_ref("upstream/main"), FALLBACK_BRANCH);
        assert_eq!(branch_from_ref("origin/-x"), FALLBACK_BRANCH);
    }
}
