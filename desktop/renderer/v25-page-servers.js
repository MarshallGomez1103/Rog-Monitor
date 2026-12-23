/*
 * v25 Servers page: the SSH fleet, connected only while the page is on screen, and the small
 * dialog that adds a server. The words are in fleet-view.js.
 * Classic IIFE exposing window.RogV25PageServers and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const FIELDS = [['alias', ''], ['target', 'user@192.0.2.10'], ['port', '22'], ['identity', '~/.ssh/id_ed25519']];
  const DIALOG = '<form class="v25-card" novalidate><h2 id="fleet-add-title" class="v25-ch" data-i18n="fleet.add"></h2>' +
    FIELDS.map(([name, hint]) => `<label><span data-i18n="fleet.f_${name}"></span><input name="${name}" type="text" ` +
      `placeholder="${hint}" autocomplete="off" spellcheck="false"${name === 'port' ? ' inputmode="numeric"' : ''}></label>`).join('') +
    '<p role="alert" class="hidden"></p><div class="fleet-add-actions">' +
    '<button type="button" class="v25-btn" data-i18n="fleet.cancel"></button>' +
    '<button type="submit" class="v25-btn sug" data-i18n="fleet.confirm"></button></div></form>';

  /** user@host[:port] as the fleet command reads it: a bare IPv6 address needs its brackets. */
  function withPort(target, port) {
    const [, user, host] = /^([^@]*)@(.*)$/.exec(target) || [];
    const fixed = host && !host.startsWith('[') && host.split(':').length > 2 ? `${user}@[${host}]` : target;
    return port ? `${fixed}:${port}` : fixed;
  }

  function createServersPage({ container, t }) {
    const page = root.RogV25Adopt.adoptPage({ container, t, titleKey: 'v25.page.srv', blocks: [] });
    const doc = container.ownerDocument;
    const add = doc.createElement('button');
    add.setAttribute('type', 'button');
    add.className = 'v25-btn';
    container.querySelector('.v25-page-head').appendChild(add);
    let dialog = null, busy = false;

    const find = (selector) => dialog.querySelector(selector);
    const field = (name) => find(`input[name="${name}"]`);
    const isOpen = () => Boolean(dialog) && !dialog.classList.contains('hidden');
    function translate() {
      add.textContent = t('fleet.add');
      dialog?.querySelectorAll('[data-i18n]').forEach((node) => { node.textContent = t(node.dataset.i18n); });
    }
    function setBusy(on) {
      busy = on;
      find('button[type="submit"]').dataset.i18n = on ? 'fleet.adding' : 'fleet.confirm';
      dialog.querySelectorAll('button').forEach((b) => {
        if (on) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled');
      });
      translate();
    }
    function complain(key, name) {
      const alert = find('[role="alert"]');
      alert.dataset.i18n = key;
      alert.classList.remove('hidden');
      translate();
      if (name) field(name).focus();
    }
    function close() {
      dialog.classList.add('hidden');
      add.focus();
    }
    function submit() {
      if (busy) return;
      const [alias, target, port, identity] = FIELDS.map(([name]) => field(name).value.trim());
      if (!alias || !target) return complain('fleet.add_need', alias ? 'target' : 'alias');
      if (port && !(/^\d+$/.test(port) && port >= 1 && port <= 65535)) return complain('fleet.add_err', 'port');
      const data = { alias, target: withPort(target, port), ...(identity && { identity }) };
      find('[role="alert"]').classList.add('hidden');
      setBusy(true);
      new Promise((resolve) => resolve(root.rog.fleetAdd(data))).then((r) => r?.ok === true, () => false).then((ok) => {
        setBusy(false);
        if (!ok) return complain('fleet.add_err');
        if (isOpen()) close(); // not when the page was left meanwhile
        root.RogFleet.added(alias);
      });
    }
    function build() {
      dialog = doc.createElement('div');
      dialog.id = 'fleet-add-dialog';
      dialog.className = 'hidden';
      for (const [name, value] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', 'fleet-add-title'], ['tabindex', '-1']]) {
        dialog.setAttribute(name, value);
      }
      dialog.innerHTML = DIALOG;
      container.appendChild(dialog);
      find('form').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
      find('button[type="button"]').addEventListener('click', () => { if (!busy) close(); });
      dialog.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (!busy) close(); // an answer on its way is not lost
      });
    }
    add.addEventListener('click', () => {
      if (!dialog) build();
      if (!busy) {
        for (const [name] of FIELDS) field(name).value = '';
        find('[role="alert"]').classList.add('hidden');
      }
      translate();
      dialog.classList.remove('hidden');
      field('alias').focus();
    });
    translate();
    return {
      ...page,
      refreshLabels() { page.refreshLabels(); translate(); },
      enter() { root.RogFleet.enter(container); },
      leave() {
        dialog?.classList.add('hidden');
        root.RogFleet.leave();
      },
    };
  }

  const api = { createServersPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageServers = api;
})(typeof window !== 'undefined' ? window : null);
