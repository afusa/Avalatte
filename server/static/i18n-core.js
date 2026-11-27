// Shared i18n engine for both web UIs: the server's pages (server/static,
// loaded as ES modules) and the agent's local dashboard (embedded into
// Avalatte.exe from this same file — see the EmbeddedResource with a Link in
// agent/Avalatte.Agent/Avalatte.Agent.csproj — and loaded as a classic
// script). Each side keeps its own string table and passes it to
// createI18n(); only the machinery lives here, so a fix to detection,
// fallback or DOM application can't drift between the two copies anymore.
//
// Written with no import/export on purpose: that makes it valid both as a
// classic <script> and as an ES module (`import './i18n-core.js'`), and in
// both cases it publishes itself as globalThis.AvalatteI18n.

(function (global) {
  const STORAGE_KEY = 'avalatte:lang';
  const SUPPORTED = ['en', 'fr'];

  /**
   * Builds an i18n instance over `dict` ({ en: {...}, fr: {...} }).
   * Language is auto-detected from the browser on first load, then
   * remembered in localStorage once the user picks one explicitly.
   *
   * options.bindLangButtons — also switch language on any click on a
   *   `.lang-btn[data-lang]` (pages that don't wire those up themselves).
   */
  function createI18n(dict, options = {}) {
    function detectLang() {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored && SUPPORTED.includes(stored)) return stored;
      const langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en'];
      for (const l of langs) {
        const base = (l || '').slice(0, 2).toLowerCase();
        if (SUPPORTED.includes(base)) return base;
      }
      return 'en';
    }

    let currentLang = detectLang();

    function t(key, params) {
      let str = (dict[currentLang] && dict[currentLang][key]) || dict.en[key] || key;
      if (params) {
        for (const k of Object.keys(params)) str = str.split(`{${k}}`).join(params[k]);
      }
      return str;
    }

    // For the common "N of a thing" pattern — callers pass both keys, since
    // English and French pluralize differently.
    function plural(n, singularKey, pluralKey, params) {
      return t(n === 1 ? singularKey : pluralKey, { n, ...params });
    }

    function getLang() {
      return currentLang;
    }

    function applyStaticTranslations() {
      document.documentElement.lang = currentLang;
      document.querySelectorAll('[data-i18n]').forEach((elm) => {
        elm.textContent = t(elm.dataset.i18n);
      });
      // Only for strings from the trusted tables above, never user data.
      document.querySelectorAll('[data-i18n-html]').forEach((elm) => {
        elm.innerHTML = t(elm.dataset.i18nHtml);
      });
      document.querySelectorAll('[data-i18n-placeholder]').forEach((elm) => {
        elm.placeholder = t(elm.dataset.i18nPlaceholder);
      });
      document.querySelectorAll('[data-i18n-title]').forEach((elm) => {
        elm.title = t(elm.dataset.i18nTitle);
      });
      document.querySelectorAll('.lang-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.lang === currentLang);
      });
      document.dispatchEvent(new CustomEvent('i18nchange'));
    }

    function setLang(lang) {
      if (!SUPPORTED.includes(lang)) return;
      currentLang = lang;
      localStorage.setItem(STORAGE_KEY, lang);
      applyStaticTranslations();
    }

    if (options.bindLangButtons) {
      document.addEventListener('click', (e) => {
        const btn = e.target.closest('.lang-btn');
        if (btn) setLang(btn.dataset.lang);
      });
    }

    // On DOMContentLoaded rather than immediately: module scripts run before
    // it fires, so by then every page module has registered its own
    // 'i18nchange' listener and sees the initial event.
    document.addEventListener('DOMContentLoaded', applyStaticTranslations);

    return { SUPPORTED, t, plural, getLang, setLang, applyStaticTranslations };
  }

  global.AvalatteI18n = { createI18n, SUPPORTED };
})(globalThis);
