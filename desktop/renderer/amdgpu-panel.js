/* ===================================================================
   AMD GPU panel (Power Center, GPU tab).
   Reads window.rog.getAmdGpu() (rog_monitor.amdgpu_ctl --json, no root)
   and changes the power limit / performance level through
   window.rog.setAmdGpu({card, action, value}) -> rog-ctl.sh amdgpu ...
   The pure part (cardView, capRequest, levelRequest) is tested in node.
   =================================================================== */

(function (root) {
  'use strict';

  const PERF_LEVELS = ['auto', 'low', 'high'];

  function num(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  // What one card row shows. Never invents a range: no min/max from the
  // kernel means no power-limit control.
  function cardView(card) {
    const c = card || {};
    const min = num(c.power_cap_min_w);
    const max = num(c.power_cap_max_w);
    const cur = num(c.power_cap_w);
    const canCap = min !== null && max !== null && cur !== null && min <= max && max > 0;
    const levels = Array.isArray(c.perf_levels) ? c.perf_levels.filter((l) => PERF_LEVELS.includes(l)) : [];
    const level = PERF_LEVELS.includes(c.perf_level) ? c.perf_level : null;
    return {
      card: String(c.card || ''),
      name: c.name ? String(c.name) : '',
      canCap,
      min: canCap ? Math.max(1, Math.ceil(min)) : null,
      max: canCap ? Math.floor(max) : null,
      cur: canCap ? Math.round(cur) : null,
      def: num(c.power_cap_default_w) !== null ? Math.round(c.power_cap_default_w) : null,
      canLevel: level !== null && levels.length > 0,
      level,
      levels: levels.length ? levels : PERF_LEVELS.slice(),
      vramMb: num(c.vram_mb),
    };
  }

  // Payload for setAmdGpu, or null when the value is outside the card's range.
  function capRequest(view, watts) {
    const w = Number(watts);
    if (!view || !view.canCap || !Number.isInteger(w) || w < view.min || w > view.max) return null;
    return { card: view.card, action: 'power-cap', value: w };
  }

  function resetRequest(view) {
    if (!view || !view.canCap) return null;
    return { card: view.card, action: 'power-cap-reset', value: null };
  }

  function levelRequest(view, level) {
    if (!view || !view.canLevel || !view.levels.includes(level)) return null;
    return { card: view.card, action: 'perf-level', value: level };
  }

  /* ---------------- DOM (renderer only) ---------------- */

  function tr(key, vars) {
    return typeof root.t === 'function' ? root.t(key, vars) : key;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  async function send(payload, status, rerender) {
    if (!payload) {
      status.textContent = tr('power.amd_bad_value');
      status.className = 'amd-status err';
      return;
    }
    status.textContent = tr('power.amd_applying');
    status.className = 'amd-status';
    let res;
    try {
      res = await root.rog.setAmdGpu(payload);
    } catch (e) {
      res = { ok: false, err: String((e && e.message) || e) };
    }
    if (res && res.ok !== false) {
      await rerender(tr('power.amd_applied'));
    } else {
      status.textContent = (res && res.err) || tr('power.amd_failed');
      status.className = 'amd-status err';
    }
  }

  function renderCard(view, rerender) {
    const box = el('section', 'amd-card');
    const title = el('h4', 'amd-title', tr('power.amd_title', { name: view.name || view.card, card: view.card }));
    box.appendChild(title);
    const status = el('p', 'amd-status');

    if (view.canCap) {
      const row = el('div', 'amd-row');
      const label = el('label', 'amd-label', tr('power.amd_cap'));
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(view.min);
      input.max = String(view.max);
      input.step = '1';
      input.value = String(view.cur);
      input.id = `amd-cap-${view.card}`;
      label.htmlFor = input.id;
      const val = el('span', 'amd-val', `${view.cur} W`);
      input.addEventListener('input', () => { val.textContent = `${input.value} W`; });
      const range = el('span', 'dim amd-range', tr('power.amd_range', { min: view.min, max: view.max }));
      const apply = el('button', 'ghost amd-apply', tr('power.amd_apply'));
      apply.type = 'button';
      apply.addEventListener('click', () => send(capRequest(view, Number(input.value)), status, rerender));
      row.append(label, input, val, range, apply);
      if (view.def !== null) {
        const reset = el('button', 'ghost amd-reset', tr('power.amd_reset', { w: view.def }));
        reset.type = 'button';
        reset.addEventListener('click', () => send(resetRequest(view), status, rerender));
        row.appendChild(reset);
      }
      box.appendChild(row);
    } else {
      box.appendChild(el('p', 'dim', tr('power.amd_no_cap')));
    }

    if (view.canLevel) {
      const row = el('div', 'amd-row');
      const label = el('label', 'amd-label', tr('power.amd_level'));
      const sel = document.createElement('select');
      sel.id = `amd-level-${view.card}`;
      label.htmlFor = sel.id;
      for (const l of view.levels) {
        const o = document.createElement('option');
        o.value = l;
        o.textContent = tr(`power.amd_level_${l}`);
        if (l === view.level) o.selected = true;
        sel.appendChild(o);
      }
      const apply = el('button', 'ghost amd-apply', tr('power.amd_apply'));
      apply.type = 'button';
      apply.addEventListener('click', () => send(levelRequest(view, sel.value), status, rerender));
      row.append(label, sel, apply);
      box.appendChild(row);
    }

    box.appendChild(el('p', 'dim amd-note', tr('power.amd_note')));
    box.appendChild(status);
    return box;
  }

  // Renders every amdgpu card into `container`. Resolves to the number of
  // cards shown (0 = no AMD GPU, nothing added).
  async function render(container, message) {
    if (!container || !root.rog || typeof root.rog.getAmdGpu !== 'function') return 0;
    let res;
    try {
      res = await root.rog.getAmdGpu();
    } catch (_e) {
      return 0;
    }
    const cards = res && Array.isArray(res.cards) ? res.cards : [];
    container.textContent = '';
    if (!cards.length) return 0;
    const rerender = (msg) => render(container, msg);
    const wrap = el('div', 'amd-gpu');
    for (const c of cards) wrap.appendChild(renderCard(cardView(c), rerender));
    container.appendChild(wrap);
    if (message) {
      const last = wrap.querySelector('.amd-status:last-of-type');
      if (last) { last.textContent = message; last.className = 'amd-status ok'; }
    }
    return cards.length;
  }

  // Strings for this panel (8 languages), registered like power.js does.
  if (root && root.i18n && typeof root.i18n.register === 'function') {
    try {
      root.i18n.register({
      "power.amd_title": {"es": "GPU AMD · {name} ({card})", "en": "AMD GPU · {name} ({card})", "fr": "GPU AMD · {name} ({card})", "it": "GPU AMD · {name} ({card})", "pt": "GPU AMD · {name} ({card})", "zh": "AMD 显卡 · {name}（{card}）", "ja": "AMD GPU · {name}（{card}）", "ko": "AMD GPU · {name} ({card})"},
      "power.amd_cap": {"es": "Límite de potencia", "en": "Power limit", "fr": "Limite de puissance", "it": "Limite di potenza", "pt": "Limite de potência", "zh": "功耗上限", "ja": "電力制限", "ko": "전력 제한"},
      "power.amd_range": {"es": "{min}–{max} W", "en": "{min}–{max} W", "fr": "{min}–{max} W", "it": "{min}–{max} W", "pt": "{min}–{max} W", "zh": "{min}–{max} W", "ja": "{min}–{max} W", "ko": "{min}–{max} W"},
      "power.amd_apply": {"es": "Aplicar", "en": "Apply", "fr": "Appliquer", "it": "Applica", "pt": "Aplicar", "zh": "应用", "ja": "適用", "ko": "적용"},
      "power.amd_reset": {"es": "Restablecer ({w} W)", "en": "Reset ({w} W)", "fr": "Réinitialiser ({w} W)", "it": "Ripristina ({w} W)", "pt": "Restaurar ({w} W)", "zh": "恢复默认（{w} W）", "ja": "既定に戻す（{w} W）", "ko": "기본값 복원 ({w} W)"},
      "power.amd_no_cap": {"es": "El driver no expone un límite de potencia para esta tarjeta.", "en": "The driver exposes no power limit for this card.", "fr": "Le pilote n’expose aucune limite de puissance pour cette carte.", "it": "Il driver non espone un limite di potenza per questa scheda.", "pt": "O driver não expõe um limite de potência para esta placa.", "zh": "驱动未为此显卡提供功耗上限。", "ja": "このカードではドライバーが電力制限を公開していません。", "ko": "드라이버가 이 카드의 전력 제한을 제공하지 않습니다."},
      "power.amd_level": {"es": "Nivel de rendimiento", "en": "Performance level", "fr": "Niveau de performance", "it": "Livello di prestazioni", "pt": "Nível de desempenho", "zh": "性能级别", "ja": "パフォーマンスレベル", "ko": "성능 수준"},
      "power.amd_level_auto": {"es": "Automático (recomendado)", "en": "Automatic (recommended)", "fr": "Automatique (recommandé)", "it": "Automatico (consigliato)", "pt": "Automático (recomendado)", "zh": "自动（推荐）", "ja": "自動（推奨）", "ko": "자동 (권장)"},
      "power.amd_level_low": {"es": "Bajo (menos calor y ruido)", "en": "Low (less heat and noise)", "fr": "Bas (moins de chaleur et de bruit)", "it": "Basso (meno calore e rumore)", "pt": "Baixo (menos calor e ruído)", "zh": "低（更少发热和噪音）", "ja": "低（発熱と騒音を抑える）", "ko": "낮음 (발열과 소음 감소)"},
      "power.amd_level_high": {"es": "Alto (relojes al máximo)", "en": "High (clocks at maximum)", "fr": "Élevé (fréquences au maximum)", "it": "Alto (frequenze al massimo)", "pt": "Alto (clocks no máximo)", "zh": "高（频率拉满）", "ja": "高（クロック最大）", "ko": "높음 (클럭 최대)"},
      "power.amd_note": {"es": "Se aplica con la contraseña de administrador y se pierde al reiniciar el equipo.", "en": "Applied with the administrator password; it resets when the computer restarts.", "fr": "Appliqué avec le mot de passe administrateur ; réinitialisé au redémarrage de l’ordinateur.", "it": "Si applica con la password di amministratore e si azzera al riavvio del computer.", "pt": "Aplicado com a senha de administrador; volta ao padrão quando o computador reinicia.", "zh": "需要管理员密码才能应用；电脑重启后恢复默认。", "ja": "管理者パスワードで適用され、再起動するとリセットされます。", "ko": "관리자 비밀번호로 적용되며 컴퓨터를 다시 시작하면 초기화됩니다."},
      "power.amd_applying": {"es": "Aplicando…", "en": "Applying…", "fr": "Application…", "it": "Applicazione…", "pt": "Aplicando…", "zh": "正在应用…", "ja": "適用中…", "ko": "적용 중…"},
      "power.amd_applied": {"es": "Aplicado.", "en": "Applied.", "fr": "Appliqué.", "it": "Applicato.", "pt": "Aplicado.", "zh": "已应用。", "ja": "適用しました。", "ko": "적용했습니다."},
      "power.amd_failed": {"es": "No se pudo aplicar.", "en": "Could not apply.", "fr": "Impossible d’appliquer.", "it": "Impossibile applicare.", "pt": "Não foi possível aplicar.", "zh": "无法应用。", "ja": "適用できませんでした。", "ko": "적용하지 못했습니다."},
      "power.amd_bad_value": {"es": "Ese valor está fuera del rango de la tarjeta.", "en": "That value is outside the card’s range.", "fr": "Cette valeur est hors de la plage de la carte.", "it": "Questo valore è fuori dall’intervallo della scheda.", "pt": "Esse valor está fora da faixa da placa.", "zh": "该数值超出显卡的范围。", "ja": "その値はカードの範囲外です。", "ko": "이 값은 카드 범위를 벗어났습니다."},
      });
    } catch (_e) { /* never blocks the UI */ }
  }

  const api = { PERF_LEVELS, cardView, capRequest, resetRequest, levelRequest, render };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogAmdGpu = api;
})(typeof window !== 'undefined' ? window : null);
