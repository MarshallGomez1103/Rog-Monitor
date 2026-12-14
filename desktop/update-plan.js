/* ROG Monitor — what the Update button compares against and how it updates.
 *
 * The app follows the repository's main branch (origin/HEAD, "master" on GitHub), not
 * whatever branch the local copy happens to track: a clone left on an old feature
 * branch would otherwise say "already up to date" forever. A copy on another branch
 * is moved to the main branch only when that loses nothing: no local changes to
 * tracked files and every local commit already in the main branch. Otherwise the
 * update stops and says why.
 *
 * `run(cmd, args, timeoutMs)` -> Promise<{ ok, out, err }> runs in the repo folder
 * (main.js `run`). The Tauri shell (commands.rs) and the TUI (tui_update.py) follow
 * the same steps. */
'use strict';

const FALLBACK_BRANCH = 'master';
const BRANCH_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/;

async function mainBranch(run) {
  const read = () => run('git', ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], 10000);
  let ref = await read();
  if (!ref.ok || !ref.out) {
    await run('git', ['remote', 'set-head', 'origin', '--auto'], 30000);
    ref = await read();
  }
  const name = ref.ok && ref.out.startsWith('origin/') ? ref.out.slice('origin/'.length).trim() : '';
  return BRANCH_RE.test(name) && !name.includes('..') ? name : FALLBACK_BRANCH;
}

async function currentBranch(run) {
  const res = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], 10000);
  return res.ok ? res.out : '';
}

async function check(run) {
  const fetch = await run('git', ['fetch', '--quiet', 'origin'], 30000);
  if (!fetch.ok) return { ok: false, err: fetch.err || 'git fetch failed' };
  const branch = await mainBranch(run);
  const target = `origin/${branch}`;
  const current = await currentBranch(run);
  const count = await run('git', ['rev-list', '--count', `HEAD..${target}`], 10000);
  const log = await run('git', ['log', '--oneline', `HEAD..${target}`, '-5'], 10000);
  return {
    ok: count.ok,
    err: count.ok ? undefined : count.err,
    behind: parseInt(count.out || '0', 10) || 0,
    log: log.out,
    branch,
    current,
  };
}

async function apply(run) {
  const fetch = await run('git', ['fetch', '--quiet', 'origin'], 30000);
  if (!fetch.ok) return { ok: false, err: fetch.err || 'git fetch failed' };
  const branch = await mainBranch(run);
  const target = `origin/${branch}`;
  const current = await currentBranch(run);
  if (current === branch) {
    const pull = await run('git', ['merge', '--ff-only', target], 60000);
    return pull.ok ? { ...pull, branch, switched: null } : pull;
  }
  const dirty = await run('git', ['status', '--porcelain', '--untracked-files=no'], 10000);
  if (!dirty.ok) return dirty;
  if (dirty.out) {
    return {
      ok: false,
      code: 'local_changes',
      err: `Hay cambios locales en la rama ${current || 'actual'}; guárdalos o descártalos antes de pasar a ${branch}. / `
        + `Local changes on ${current || 'this branch'}; commit or discard them before moving to ${branch}.`,
    };
  }
  const contained = await run('git', ['merge-base', '--is-ancestor', 'HEAD', target], 10000);
  if (!contained.ok) {
    return {
      ok: false,
      code: 'diverged',
      err: `La copia está en ${current || 'otra rama'} con commits que no están en ${branch}; no se movió. / `
        + `This copy is on ${current || 'another branch'} with commits that are not in ${branch}; it was left as is.`,
    };
  }
  const local = await run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], 10000);
  if (local.ok && local.out) {
    const behindOnly = await run('git', ['merge-base', '--is-ancestor', `refs/heads/${branch}`, target], 10000);
    if (!behindOnly.ok) {
      return {
        ok: false,
        code: 'diverged',
        err: `La rama local ${branch} tiene commits que no están en GitHub; no se movió. / `
          + `The local ${branch} branch has commits that are not on GitHub; nothing was changed.`,
      };
    }
  }
  let sw = await run('git', ['checkout', '--quiet', branch], 30000);
  if (!sw.ok) sw = await run('git', ['checkout', '--quiet', '-b', branch, '--track', target], 30000);
  if (!sw.ok) return sw;
  const ff = await run('git', ['merge', '--ff-only', target], 60000);
  return ff.ok ? { ...ff, branch, switched: current || null } : ff;
}

module.exports = { mainBranch, check, apply, FALLBACK_BRANCH };
