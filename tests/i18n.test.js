// Idiomas: los siete tienen las mismas claves y las mismas variables {…}.
import { describe, expect, it } from 'vitest';

await import('../i18n.js');
await import('../strings.js');
const I = globalThis.I18N;
const vars = (v) => [...String(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

describe('Siete idiomas', () => {
  const es = Object.keys(I.dict.es).sort();
  it('todos tienen las mismas claves que el español', () => {
    expect(I.LANGS).toEqual(['es', 'en', 'ca', 'fr', 'de', 'it', 'pt']);
    for (const l of I.LANGS) expect(Object.keys(I.dict[l]).sort(), l).toEqual(es);
  });
  it('mismas variables en cada texto y ninguno vacío', () => {
    for (const k of es) for (const l of I.LANGS) {
      expect(vars(I.dict[l][k]), `${l}.${k}`).toBe(vars(I.dict.es[k]));
      expect(String(I.dict[l][k]).trim(), `${l}.${k}`).not.toBe('');
    }
  });
  it('cambia de idioma y formatea números con su separador', () => {
    I.set('de');
    expect(I.t('undo')).toBe('Rückgängig');
    expect(I.num(-8.25, 1)).toMatch(/^-8,[23]$/);
    I.set('en');
    expect(I.num(-8.2, 1)).toBe('-8.2');
    I.set('es');
    expect(I.t('clave inexistente')).toBe('clave inexistente');
  });
});
