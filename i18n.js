// i18n: siete idiomas, uno cada vez, elegido en un desplegable. Los textos van en strings.js como
// I18N.add({ es: {...}, en: {...}, ca: {...}, fr: {...}, de: {...}, it: {...}, pt: {...} }).
//
// - I18N.t('clave', { nombre: valor }) devuelve el texto en el idioma actual, con {nombre} sustituido.
//   Si falta en un idioma, cae al inglés y luego al español.
// - I18N.num(x, decimales) formatea un número con el separador decimal del idioma.
// - El idioma se recuerda en localStorage; la primera vez se toma del idioma del sistema.
// - En el HTML: data-i18n="clave" (texto), data-i18n-title (title).
// - I18N.select(elemento <select>) llena el desplegable de idiomas y lo mantiene al día.

const I18N = {
  LANGS: ['es', 'en', 'ca', 'fr', 'de', 'it', 'pt'],
  /** Nombre de cada idioma en su propio idioma. */
  NAMES: { es: 'Español', en: 'English', ca: 'Català', fr: 'Français', de: 'Deutsch', it: 'Italiano', pt: 'Português' },
  lang: 'es',
  dict: { es: {}, en: {}, ca: {}, fr: {}, de: {}, it: {}, pt: {} },
  key: 'addon',
  listeners: [],

  add(strings) {
    for (const l of I18N.LANGS) Object.assign(I18N.dict[l], strings[l] ?? {});
  },

  /** Elige el idioma: el guardado, o el del sistema si es uno de los siete, o español. */
  init(storageKey) {
    I18N.key = storageKey;
    let saved;
    try { saved = localStorage.getItem(`${storageKey}.lang`); } catch {}
    const sys = (globalThis.navigator?.language ?? 'es').toLowerCase().slice(0, 2);
    I18N.lang = I18N.LANGS.includes(saved) ? saved : I18N.LANGS.includes(sys) ? sys : 'es';
    return I18N.lang;
  },

  t(k, params = {}) {
    let v = I18N.dict[I18N.lang]?.[k] ?? I18N.dict.en[k] ?? I18N.dict.es[k];
    if (v === undefined) return k;
    if (typeof v === 'function') v = v(params);
    return String(v).replace(/\{(\w+)\}/g, (m, n) => (params[n] !== undefined ? String(params[n]) : m));
  },

  /** Número con el separador decimal del idioma; '–' si no es finito. */
  num(x, digits = 1) {
    if (!Number.isFinite(x)) return '–';
    try {
      return new Intl.NumberFormat(I18N.lang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(x);
    } catch {
      return x.toFixed(digits);
    }
  },

  set(lang) {
    if (!I18N.LANGS.includes(lang) || lang === I18N.lang) return;
    I18N.lang = lang;
    try { localStorage.setItem(`${I18N.key}.lang`, lang); } catch {}
    if (globalThis.document) I18N.apply();
    for (const fn of I18N.listeners) fn(lang);
  },

  onChange(fn) {
    I18N.listeners.push(fn);
    return () => { I18N.listeners = I18N.listeners.filter((f) => f !== fn); };
  },

  /** Pone los textos fijos del HTML. */
  apply(root = document) {
    document.documentElement.lang = I18N.lang;
    for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = I18N.t(el.dataset.i18n);
    for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = I18N.t(el.dataset.i18nTitle);
  },

  /** Llena un <select> con los siete idiomas y lo conecta. */
  select(sel) {
    sel.innerHTML = '';
    for (const l of I18N.LANGS) {
      const o = document.createElement('option');
      o.value = l;
      o.textContent = I18N.NAMES[l];
      sel.appendChild(o);
    }
    sel.value = I18N.lang;
    sel.onchange = () => I18N.set(sel.value);
    I18N.onChange(() => { sel.value = I18N.lang; });
  },
};

globalThis.I18N = I18N;
