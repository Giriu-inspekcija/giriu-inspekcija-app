/* UI language only. User content and stored values are never translated. */
(() => {
  'use strict';
  const storageKey = 'gi-language-v1';
  const supported = value => value === 'lt' || value === 'en';
  const doc = window.document;
  function readPreference() {
    // The URL is used when browser storage is unavailable, and also supports
    // sharing an explicit language link without changing the app's route/hash.
    try {
      const value = new URL(window.location.href).searchParams.get('lang');
      if (supported(value)) {
        // OAuth returns to the canonical path without query parameters. Keep
        // an explicit language link as the preference across that redirect.
        for (const kind of ['localStorage', 'sessionStorage']) {
          try { window[kind].setItem(storageKey, value); } catch {}
        }
        return value;
      }
    } catch {}
    for (const kind of ['localStorage', 'sessionStorage']) {
      try {
        const value = window[kind].getItem(storageKey);
        if (supported(value)) return value;
      } catch {}
    }
    const preferred = window.navigator?.languages?.[0] || window.navigator?.language || 'lt';
    return /^lt(?:-|$)/i.test(preferred) ? 'lt' : 'en';
  }
  let selected = readPreference(), navigating = false;
  const language = () => selected;
  const locale = () => selected === 'en' ? 'en-GB' : 'lt-LT';
  function t(source, params = {}) {
    const key = String(source ?? '');
    const dictionary = window.giEnglishTranslations || {};
    const translated = selected === 'en' && Object.hasOwn(dictionary, key)
      && typeof dictionary[key] === 'string' ? dictionary[key] : key;
    return translated.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name) =>
      params != null && Object.hasOwn(params, name) ? String(params[name] ?? '') : match);
  }

  // Only explicitly marked application text is translated. No DOM-wide text
  // replacement, MutationObserver, innerHTML translation or user-data scan.
  const sources = new WeakMap();
  const attributeNames = ['placeholder', 'title', 'aria-label', 'alt', 'content'];
  function original(element, name, value) {
    let saved = sources.get(element);
    if (!saved) { saved = new Map(); sources.set(element, saved); }
    if (!saved.has(name)) saved.set(name, value);
    return saved.get(name);
  }
  function apply(root = doc) {
    if (!root?.querySelectorAll) return;
    const selector = '[data-i18n],' + attributeNames.map(name => '[data-i18n-' + name + ']').join(',');
    const elements = [...root.querySelectorAll(selector)];
    if (root.matches?.(selector)) elements.unshift(root);
    for (const element of elements) {
      if (element.hasAttribute('data-i18n') && !element.children.length) {
        const source = original(element, 'text', element.getAttribute('data-i18n') || element.textContent);
        const match = source.match(/^(\s*)([\s\S]*?)(\s*)$/);
        element.textContent = match[1] + t(match[2]) + match[3];
      }
      for (const name of attributeNames) {
        if (!element.hasAttribute('data-i18n-' + name)) continue;
        const source = original(element, name, element.getAttribute('data-i18n-' + name)
          || element.getAttribute(name) || '');
        element.setAttribute(name, t(source));
      }
    }
  }

  // Keep draft checks local to this page. No field value or selected file is
  // saved in browser storage. Baselines are captured before a user's first edit.
  const baselines = new WeakMap(), edited = new Set(), draftChecks = new Set();
  const editable = element => element?.matches?.('input, textarea, select')
    && !['button', 'submit', 'reset', 'hidden', 'image'].includes(element.type)
    && !element.readOnly && !element.closest?.('[data-no-dirty-check]');
  function snapshot(element, useDefault = false) {
    if (element.type === 'file') {
      return JSON.stringify(Array.from(element.files || [], file =>
        [file.name, file.size, file.lastModified]));
    }
    if (element.type === 'checkbox' || element.type === 'radio')
      return useDefault ? element.defaultChecked : element.checked;
    if (element.tagName === 'SELECT') {
      return JSON.stringify(Array.from(element.options || [])
        .filter(option => useDefault ? option.defaultSelected : option.selected)
        .map(option => option.value));
    }
    return String(useDefault ? element.defaultValue ?? '' : element.value ?? '');
  }
  function rememberBeforeEdit(event) {
    const element = event.target;
    if (editable(element) && !baselines.has(element)) baselines.set(element, snapshot(element));
  }
  function recordEdit(event) {
    const element = event.target;
    if (!editable(element)) return;
    if (!baselines.has(element)) {
      // Autofill and file pickers may dispatch a change without focusin.
      baselines.set(element, element.type === 'file' ? '[]' : snapshot(element, true));
    }
    edited.add(element);
  }
  function hasUnsavedChanges() {
    for (const element of edited) {
      if (element.isConnected === false) { edited.delete(element); continue; }
      if (element.closest?.('dialog')?.open === false) continue;
      if (snapshot(element) !== baselines.get(element)) return true;
    }
    for (const {check} of draftChecks) {
      try { if (check()) return true; }
      catch { return true; } // An uncertain draft state still needs confirmation.
    }
    return false;
  }
  function addDraftCheck(check) {
    if (typeof check !== 'function') throw new TypeError('Draft check must be a function');
    const registration = {check};
    draftChecks.add(registration);
    return () => draftChecks.delete(registration);
  }
  function markClean(root) {
    if (!root) return;
    const controls = [...(root.querySelectorAll?.('input, textarea, select') || [])];
    if (editable(root)) controls.push(root);
    for (const element of controls) {
      baselines.set(element, snapshot(element)); edited.delete(element);
    }
  }
  function setLanguage(next) {
    if (!supported(next) || next === selected || navigating) return false;
    if (hasUnsavedChanges() && !window.confirm(t('Keičiant kalbą puslapis bus įkeltas iš naujo. Neišsaugoti formos duomenys ir pasirinkti failai bus prarasti. Keisti kalbą?'))) return false;
    let persisted = false;
    for (const kind of ['localStorage', 'sessionStorage']) {
      try { window[kind].setItem(storageKey, next); persisted = true; } catch {}
    }
    // A rapid second click must not start another language navigation.
    navigating = true;
    if (!persisted || new URL(window.location.href).searchParams.has('lang')) {
      const url = new URL(window.location.href);
      url.searchParams.set('lang', next);
      window.location.replace(url.href);
    } else window.location.reload();
    return true;
  }
  function start() {
    doc.documentElement.lang = selected;
    apply();
    // The release builder owns the exact appVersion element source format.
    const version = doc.getElementById('appVersion');
    if (version) version.setAttribute('title', t('Programėlės versija'));
    for (const button of doc.querySelectorAll('[data-language]')) {
      button.setAttribute('aria-pressed', String(button.dataset.language === selected));
      button.addEventListener('click', () => setLanguage(button.dataset.language));
    }
    for (const select of doc.querySelectorAll('[data-language-select]')) {
      select.value = selected;
      select.addEventListener('change', () => {
        if (!setLanguage(select.value)) select.value = selected;
      });
    }
    const spark = doc.getElementById('brandSpark');
    const snow = doc.getElementById('winterSnow');
    const snowbank = doc.getElementById('winterSnowbank');
    const winterToggle = doc.getElementById('winterToggle');
    if (spark || snow || snowbank) {
      const now = new Date();
      const festive = now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 6);
      if (spark) spark.hidden = !festive;
      if (snowbank) snowbank.hidden = !festive;
      const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
      const snowPreference = 'gi-winter-snow-paused';
      let paused = false;
      try { paused = window.localStorage.getItem(snowPreference) === '1'; } catch {}
      const refreshSnow = () => {
        if (snow) snow.hidden = !festive || paused || motion.matches;
        if (winterToggle) {
          winterToggle.hidden = !festive || motion.matches;
          winterToggle.textContent = t(paused ? 'Įjungti snygį' : 'Sustabdyti snygį');
        }
      };
      winterToggle?.addEventListener('click', () => {
        paused = !paused;
        try { window.localStorage.setItem(snowPreference, paused ? '1' : '0'); } catch {}
        refreshSnow();
      });
      motion.addEventListener?.('change', refreshSnow);
      refreshSnow();
    }
    doc.addEventListener('focusin', rememberBeforeEdit, true);
    doc.addEventListener('beforeinput', rememberBeforeEdit, true);
    doc.addEventListener('input', recordEdit, true);
    doc.addEventListener('change', recordEdit, true);
    doc.addEventListener('reset', event => {
      // Reset is the application's existing signal that a submitted draft has
      // been cleared. Wait for the browser's default reset to finish.
      queueMicrotask(() => {
        if (event.defaultPrevented) return;
        markClean(event.target);
        for (const element of edited) {
          if (element.form === event.target) {
            baselines.set(element, snapshot(element)); edited.delete(element);
          }
        }
      });
    }, true);
  }
  window.giI18n = Object.freeze({t, language, locale, apply, setLanguage, hasUnsavedChanges, markClean, addDraftCheck});
  if (doc) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start, {once: true});
    else start();
  }
})();
