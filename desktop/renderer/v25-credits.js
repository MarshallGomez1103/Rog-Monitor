/*
 * v25 Credits view: renders design inspiration cards with strict HTTPS links.
 * Classic IIFE exposing window.RogV25Credits and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const CREDITS_REFS = Object.freeze([
    Object.freeze({
      id: 'mission-center',
      name: 'Mission Center',
      url: 'https://missioncenter.io',
      displayUrl: 'missioncenter.io',
      descKey: 'credits.mission_desc',
      fallbackDesc: {
        en: 'Per-component pages, flat-fill graphs, and the thumbnail sidebar list.',
        es: 'La página por componente, las gráficas de color plano y la lista lateral con miniaturas.',
      },
    }),
    Object.freeze({
      id: 'resources',
      name: 'Resources',
      url: 'https://github.com/nokyan/resources',
      displayUrl: 'github.com/nokyan/resources',
      descKey: 'credits.resources_desc',
      fallbackDesc: {
        en: 'The collapsible sidebar, cards, and typography.',
        es: 'El panel lateral que se abre y se cierra, las tarjetas y la tipografía.',
      },
    }),
    Object.freeze({
      id: 'tmog',
      name: 'TMOG · Task Manager OG',
      url: 'https://tmog.org',
      displayUrl: 'tmog.org',
      descKey: 'credits.tmog_desc',
      fallbackDesc: {
        en: 'The full sidebar list, power and thermal pages, and the theme concept.',
        es: 'La lista completa del panel, las páginas de energía y térmico, y la idea de los temas.',
      },
    }),
    Object.freeze({
      id: 'btop',
      name: 'btop',
      url: 'https://github.com/aristocratos/btop',
      displayUrl: 'github.com/aristocratos/btop',
      descKey: 'credits.btop_desc',
      fallbackDesc: {
        en: 'The Neon-on-pure-black theme idea.',
        es: 'La idea del tema Neón sobre negro puro.',
      },
    }),
  ]);

  function esc(value) {
    if (root && root.RogUiUtils && typeof root.RogUiUtils.escapeHtml === 'function') {
      return root.RogUiUtils.escapeHtml(value);
    }
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function currentLang() {
    try {
      if (root && root.i18n && typeof root.i18n.get === 'function') {
        const l = root.i18n.get();
        if (l) return String(l).slice(0, 2).toLowerCase();
      }
      if (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang) {
        return String(document.documentElement.lang).slice(0, 2).toLowerCase();
      }
    } catch (_) { /* ignore */ }
    return 'en';
  }

  function tr(translateFn, key, fallbacks) {
    const fn = typeof translateFn === 'function'
      ? translateFn
      : (root && typeof root.t === 'function' ? root.t : null);
    if (fn) {
      try {
        const out = fn(key);
        if (typeof out === 'string' && out && out !== key) return out;
      } catch (_) { /* ignore */ }
    }
    if (typeof fallbacks === 'string') return fallbacks;
    const lang = currentLang();
    return (fallbacks && (fallbacks[lang] || fallbacks.en)) || key;
  }

  function isSafeHttpsUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.startsWith('https://')) return false;
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === 'https:' && Boolean(parsed.hostname);
    } catch (_) {
      return false;
    }
  }

  function renderCardHtml(ref, translateFn) {
    const desc = tr(translateFn, ref.descKey, ref.fallbackDesc);
    const linkHtml = isSafeHttpsUrl(ref.url)
      ? `<a href="${esc(ref.url)}" target="_blank" rel="noopener noreferrer" style="color: var(--acc); font-weight: 600; text-decoration: none">${esc(ref.displayUrl)} ↗</a>`
      : `<span class="v25-lb">${esc(ref.displayUrl)}</span>`;
    return '<article class="v25-card">'
      + `<h2 class="v25-ch" style="font-size: 17px">${esc(ref.name)}</h2>`
      + `<span style="font-size: 14px">${esc(desc)}</span>`
      + linkHtml
      + '</article>';
  }

  function renderCreditsHtml(translateFn) {
    const title = tr(translateFn, 'credits.title', { en: 'Credits', es: 'Créditos' });
    const intro = tr(translateFn, 'credits.intro', {
      en: 'These applications were only a visual inspiration: how a page, a graph or a theme can look. No code was taken from them: all the code is ours. Thanks to the people who make them.',
      es: 'Estas aplicaciones fueron solo una inspiración visual: cómo puede verse una página, una gráfica o un tema. No se tomó código de ellas: todo el código es nuestro. Gracias a quienes las hacen.',
    });
    const cards = CREDITS_REFS.map((ref) => renderCardHtml(ref, translateFn)).join('');
    return '<section class="v25-credits-page" style="display: flex; flex-direction: column; gap: 14px">'
      + '<div style="display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap">'
      + `<h1 style="margin: 0; font-size: 26px; font-weight: 800">${esc(title)}</h1>`
      + '</div>'
      + `<p style="margin: 0; max-width: 760px; font-size: 15px; line-height: 1.5">${esc(intro)}</p>`
      + `<div class="v25-credits-grid">${cards}</div>`
      + '</section>';
  }

  function mountCredits(containerEl, translateFn) {
    if (!containerEl) return null;
    if (typeof containerEl._v25CreditsDestroy === 'function') {
      containerEl._v25CreditsDestroy();
    }
    containerEl.innerHTML = renderCreditsHtml(translateFn);

    const onClick = (e) => {
      const target = e && e.target;
      const link = target && typeof target.closest === 'function'
        ? target.closest('a[href]')
        : (target && String(target.tagName || '').toUpperCase() === 'A' ? target : null);
      if (!link) return;
      const href = typeof link.getAttribute === 'function' ? link.getAttribute('href') : link.href;
      if (!isSafeHttpsUrl(href)) {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        return;
      }
      if (root && root.rog && typeof root.rog.openExternal === 'function') {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        Promise.resolve(root.rog.openExternal(href)).catch(() => {});
      }
    };

    if (typeof containerEl.addEventListener === 'function') {
      containerEl.addEventListener('click', onClick);
    }

    const destroy = () => {
      if (typeof containerEl.removeEventListener === 'function') {
        containerEl.removeEventListener('click', onClick);
      }
      if (containerEl._v25CreditsDestroy === destroy) {
        delete containerEl._v25CreditsDestroy;
      }
    };
    containerEl._v25CreditsDestroy = destroy;

    return {
      refresh(nextTranslateFn) {
        containerEl.innerHTML = renderCreditsHtml(nextTranslateFn || translateFn);
      },
      destroy,
    };
  }

  const api = {
    CREDITS_REFS,
    isSafeHttpsUrl,
    renderCreditsHtml,
    mountCredits,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25Credits = api;
})(typeof window !== 'undefined' ? window : null);
