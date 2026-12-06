/* Shared signup/profile name format checks. The server validates again.
 * Names are self-declared; this checks form, not a person's identity. */
(() => {
  'use strict';
  const tr=(text,params={})=>(globalThis.giI18n||globalThis.window?.giI18n)?.t(text,params) ?? String(text).replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
  const forbidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
  const spaces = /\p{Zs}+/gu;
  // Match the server's UTF-8 letter class and common combining-diacritic blocks.
  const component = /^\p{L}[\p{L}\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]*$/u;
  const letterCount = /\p{L}/gu;
  const normalMessage = tr('Įrašykite pilną vardą ir pavardę, ne inicialus.');

  function normalize(value) {
    if (typeof value !== 'string') return '';
    return value.normalize('NFC').replace(spaces, ' ').replace(/^ +| +$/g, '');
  }
  function validate(input) {
    const value = normalize(input);
    const invalid = error => ({valid: false, value, error});
    if (typeof input !== 'string' || !value) return invalid(normalMessage);
    // Check the original too: normalization must never make hidden controls valid.
    if (forbidden.test(input) || forbidden.test(value))
      return invalid(tr('Varde ir pavardėje negali būti valdymo ar nematomų simbolių.'));
    if ([...value].length > 100) return invalid(tr('Vardas ir pavardė gali turėti iki 100 simbolių.'));
    const words = value.split(' ');
    if (words.length < 2) return invalid(normalMessage);
    for (const word of words) {
      for (const segment of word.split('-')) {
        const parts = segment.split(/['’ʼ]/u);
        if (!parts.every(part => component.test(part))) return invalid(normalMessage);
        const count = parts.reduce((total, part) => total + (part.match(letterCount) || []).length, 0);
        if (count < 2) return invalid(normalMessage);
      }
    }
    return {valid: true, value, error: ''};
  }
  window.giProfileName = Object.freeze({normalize, validate});
})();
