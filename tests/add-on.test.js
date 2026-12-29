// Gain Staging: pruebas con Luna.MockEngine, sin LUNA. `npm test`.
import { describe, expect, it } from 'vitest';
import { Luna } from '@uaudio/luna-builder-sdk';

globalThis.Luna = Luna;
await import('../presets.js');
await import('../logic.js');
const L = globalThis.AddOnLogic;
const P = (id) => L.preset(id);

describe('Escala del medidor (calibrada en LUNA 3.1.2 con tonos de 1 kHz)', () => {
  const MEASURED = [[0, 1.0], [-3, 0.90909], [-6, 0.81818], [-10, 0.69697], [-12, 0.63636], [-18, 0.45455], [-20, 0.39394], [-30, 0.24242], [-40, 0.14545]];
  it('convierte cada lectura medida a su dBFS', () => {
    for (const [db, v] of MEASURED) expect(L.meterToDb(v)).toBeCloseTo(db, 1);
  });
  it('dbToMeter es la inversa', () => {
    for (const db of [0, -3.5, -12, -19.9, -25, -35, -50]) expect(L.meterToDb(L.dbToMeter(db))).toBeCloseTo(db, 6);
  });
  it('silencio es -Infinity', () => {
    expect(L.meterToDb(0)).toBe(-Infinity);
    expect(L.dbToMeter(-Infinity)).toBe(0);
  });
  it('signal_level_peak del Apollo: lineal o dB', () => {
    expect(L.inputPeakToDb(0.5)).toBeCloseTo(-6.02, 2);
    expect(L.inputPeakToDb(-18)).toBe(-18);
    expect(L.inputPeakToDb(-144)).toBe(-Infinity);
  });
});

describe('Presets (configuración)', () => {
  it('Estándar es el preset por defecto, con -14 por pista; la referencia común sigue en -10', () => {
    expect(L.defaultPresetId()).toBe('standard');
    expect(L.targetPeak(P('standard'))).toBe(-14);
    expect(L.targetPeak(P('mixmaster'))).toBe(-10);
    expect(L.targetPeak(P('trim'))).toBe(-15);
  });
  it('semáforo: verde < -6, ámbar -6…-3, rojo desde -3', () => {
    expect(L.light(-6.1)).toBe('green');
    expect(L.light(-6)).toBe('amber');
    expect(L.light(-3.1)).toBe('amber');
    expect(L.light(-3)).toBe('red');
  });
});

describe('Diagnóstico por pista', () => {
  const an = (peakDb, noiseDb = -90, rmsDb = peakDb - 8) => ({ clips: 1, peakDb, rmsDb, noiseDb, seconds: 10 });
  it('dentro de banda: sin cambio', () => {
    const r = L.classify({ analysis: an(-15), trimDb: 0 }, P('standard'));
    expect(r.state).toBe('inBand');
    expect(r.proposal).toBeNull();
  });
  it('alta: propone bajar hasta la referencia (el trim actual cuenta)', () => {
    const r = L.classify({ analysis: an(-1.8), trimDb: 0 }, P('standard'));
    expect(r.state).toBe('high');
    expect(r.proposal).toEqual({ trim: -12.2, delta: -12.2 });
    const r2 = L.classify({ analysis: an(-1.8), trimDb: -3 }, P('standard'));
    expect(r2.peakNow).toBeCloseTo(-4.8, 6);
    expect(r2.proposal).toEqual({ trim: -12.2, delta: -9.2 });
  });
  it('baja y limpia: propone subir', () => {
    const r = L.classify({ analysis: an(-21, -90), trimDb: 0 }, P('standard'));
    expect(r.state).toBe('lowClean');
    expect(r.proposal.delta).toBe(7);
  });
  it('baja y ruidosa (S/R < 45 dB): aviso, no sube', () => {
    const r = L.classify({ analysis: an(-30, -58), trimDb: 0 }, P('standard'));
    expect(r.state).toBe('lowNoisy');
    expect(r.proposal).toBeNull();
  });
  it('el preset Trim por pista apunta a -15', () => {
    const r = L.classify({ analysis: an(-8), trimDb: 0 }, P('trim'));
    expect(r.proposal.trim).toBe(-7);
  });
  it('excluida, sin audio o sin trim: sin propuesta', () => {
    expect(L.classify({ analysis: an(-1), trimDb: 0, excluded: true }, P('standard')).state).toBe('excluded');
    expect(L.classify({ analysis: { clips: 0 }, trimDb: 0 }, P('standard')).state).toBe('noAudio');
    expect(L.classify({ analysis: an(-1), trimDb: undefined }, P('standard')).state).toBe('noTrim');
  });
});

describe('Análisis del audio (vista general simulada)', () => {
  it('pico exacto con ganancia de clip, ruido del tramo bajo, sin contar silencio digital', async () => {
    const W = L.windowPairs();
    // 40 ventanas: 20 de música (pico 0.5), 10 de ruido (0.001 = -60 dBFS), 10 de silencio digital
    const pairs = [...Array(20 * W).fill(0.5), ...Array(10 * W).fill(0.001), ...Array(10 * W).fill(0)];
    const pairNs = Luna.OVERVIEW_PAIR_NS;
    const source = { id: 'src' };
    const clip = { muted: { value: false }, gain: { value: 6.0206 } }; // x2
    const session = { playlistFor: () => ({ clips: { load: async () => {}, items: [clip] } }) };
    const res = await L.analyzeTrack(session, {}, {
      audioOf: () => ({ source, startNs: 0, stopNs: pairs.length * pairNs }),
      readPage: async (_s, index, count) => {
        const sl = pairs.slice(index, index + count);
        return { count: sl.length, channels: [{ min: sl.map((v) => -v), max: sl }] };
      },
    });
    expect(res.clips).toBe(1);
    expect(res.peakDb).toBeCloseTo(0, 2);          // 0.5 x 2 = 1.0
    expect(res.noiseDb).toBeCloseTo(-53.98, 1);    // 0.001 x 2
    expect(res.rmsDb).toBeLessThan(res.peakDb);
  });

  it('material continuo (sin tramos tranquilos): ruido no medible y no frena la subida', async () => {
    const W = L.windowPairs();
    const pairs = Array.from({ length: 40 * W }, (_, i) => (Math.floor(i / W) % 2 ? 0.05 : 0.08)); // -26 / -22 dBFS
    const session = { playlistFor: () => ({ clips: { load: async () => {}, items: [{ muted: { value: false } }] } }) };
    const res = await L.analyzeTrack(session, {}, {
      audioOf: () => ({ source: {}, startNs: 0, stopNs: pairs.length * Luna.OVERVIEW_PAIR_NS }),
      readPage: async (_s, index, count) => { const sl = pairs.slice(index, index + count); return { count: sl.length, channels: [{ min: sl, max: sl }] }; },
    });
    expect(Number.isNaN(res.noiseDb)).toBe(true);
    expect(L.classify({ analysis: res, trimDb: 0 }, P('standard')).state).toBe('lowClean');
  });
});

describe('Tarjetas y avisos', () => {
  it('headroom del bus de mezcla según Estándar (10–15 dB)', () => {
    expect(L.masterState(-2.1, P('standard')).color).toBe('red');
    expect(L.masterState(-12, P('standard')).color).toBe('green');
    expect(L.masterState(-20, P('standard')).color).toBe('amber');
    expect(L.masterState(-Infinity, P('standard')).key).toBe('needPlay');
  });
  it('pico de mezcla según Mezcla y máster (-6…-3)', () => {
    expect(L.masterState(-4, P('mixmaster')).color).toBe('green');
    expect(L.masterState(-1, P('mixmaster')).color).toBe('red');
  });
  it('margen de bus de 3 dB en Trim por pista', () => {
    expect(L.busState(-6.5, P('trim')).color).toBe('green');
    expect(L.busState(-2, P('trim')).color).toBe('red');
  });
  it('avisos: ruidosa, por encima de la referencia, limitador no medible', () => {
    const rows = [
      { name: 'Coros', fader: 0, result: L.classify({ analysis: { clips: 1, peakDb: -30, rmsDb: -38, noiseDb: -58 }, trimDb: 0 }, P('trim')) },
      { name: 'Bombo', fader: 0, result: L.classify({ analysis: { clips: 1, peakDb: -8.2, rmsDb: -18, noiseDb: -72 }, trimDb: 0 }, P('trim')) },
    ];
    const w = L.warnings(rows, { masterPeak: -Infinity }, P('trim'));
    expect(w.map((x) => x.key)).toEqual(['wNoisy', 'wAbove', 'iLimiter']);
  });
});

describe('Aplicar y Trim a 0 (LUNA simulado)', () => {
  const trimNode = (engine, path, v = 0) => engine.addNode(`${path}/controls/input_trim_mono`, {
    properties: { uid: `trim_${path.split('/').pop()}`, name: 'input_trim_mono', control_type: 'input_trim_mono', value: v, real_value: v,
      initialized: true, touch_count: 0, real_values: [], string_values: [], taper: '+12' },
    commands: { set_touch: () => null },
  });
  async function setup(start = { Voz: 0, Bajo: 0, Gtr: -4 }) {
    const engine = new Luna.MockEngine();
    engine.addSession('abc', { name: 'Demo', tracks: Object.keys(start) });
    for (const [id, v] of Object.entries(start)) trimNode(engine, `/sessions/abc/tracks/${id}`, v);
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    const session = await luna.session();
    await session.tracks.load();
    const tracks = Object.keys(start).map((id) => session.tracks.byId(id));
    await Promise.all(tracks.map((tk) => tk.controls.load()));
    return { engine, session, tracks };
  }
  const trimOf = (engine, id) => engine.value(`/sessions/abc/tracks/${id}/controls/input_trim_mono`, 'real_value');
  const sentSince = (engine, n) => engine.requests.slice(n).map((r) => r.path.split('/').pop());

  it('una fila: cambia solo esa pista, en un paso de deshacer', async () => {
    const { engine, session, tracks: [voz] } = await setup();
    const before = engine.requests.length;
    expect(await L.applyTrims(session, [{ track: voz, trim: -6.8 }], 'GS')).toBe(1);
    await engine.settled();
    expect(trimOf(engine, 'Voz')).toBe(-6.8);
    expect(trimOf(engine, 'Bajo')).toBe(0);
    const sent = sentSince(engine, before);
    expect(sent[0]).toBe('begin_transaction');
    expect(sent.at(-1)).toBe('commit_transaction');
  });

  it('toda la sesión: varias pistas en un solo paso, se salta las que ya están', async () => {
    const { engine, session, tracks: [voz, bajo, gtr] } = await setup();
    const before = engine.requests.length;
    expect(await L.applyTrims(session, [{ track: voz, trim: 6 }, { track: bajo, trim: -3.5 }, { track: gtr, trim: -4 }], 'GS')).toBe(2);
    await engine.settled();
    expect(trimOf(engine, 'Voz')).toBe(6);
    expect(trimOf(engine, 'Bajo')).toBe(-3.5);
    expect(sentSince(engine, before).filter((p) => p === 'begin_transaction').length).toBe(1);
  });

  it('Trim a 0 dB en la pista seleccionada', async () => {
    const { engine, session, tracks: [, , gtr] } = await setup();
    expect(await L.trimToZero(session, [gtr], 'Trim a 0 dB')).toBe(1);
    await engine.settled();
    expect(trimOf(engine, 'Gtr')).toBe(0);
  });

  it('sin nada que cambiar no abre transacción', async () => {
    const { engine, session, tracks: [voz] } = await setup();
    const before = engine.requests.length;
    expect(await L.trimToZero(session, [voz], 'x')).toBe(0);
    expect(sentSince(engine, before)).not.toContain('begin_transaction');
  });
});

describe('Envolvente de ganancia de clip', () => {
  const W = () => L.windowPairs();
  const pairNs = Luna.OVERVIEW_PAIR_NS;
  const run = (pairs, clip, curve) => L.analyzeTrack({ playlistFor: () => ({ clips: { load: async () => {}, items: [clip] } }) }, {}, {
    audioOf: () => ({ source: {}, startNs: 0, stopNs: pairs.length * pairNs }),
    readPage: async (_s, index, count) => { const sl = pairs.slice(index, index + count); return { count: sl.length, channels: [{ min: sl.map((v) => -v), max: sl }] }; },
    gainCurveOf: async () => curve,
  });

  it('gainCurve: lineal en dB entre puntos, los extremos se mantienen, sin puntos = null', () => {
    const c = L.gainCurve([{ tick: 960, value: -6 }, { tick: 0, value: 0 }], (tk) => tk * 1000);
    expect(c(480e3)).toBeCloseTo(-3, 6);
    expect(c(5e6)).toBe(-6);
    expect(L.gainCurve([], (x) => x)).toBeNull();
  });

  it('con envolvente se usa la envolvente, no la ganancia fija', async () => {
    const pairs = Array(40 * W()).fill(0.5); // -6 dBFS constante
    const n = pairs.length * pairNs;
    // de -24 dB a +6 dB a lo largo del clip: el pico queda al final, 0.5 × 2 = 0 dBFS
    const curve = L.gainCurve([{ tick: 0, value: -24 }, { tick: 1, value: 6 }], (tk) => tk * n);
    const res = await run(pairs, { muted: { value: false }, gain: { value: -20 } }, curve);
    expect(res.peakDb).toBeCloseTo(0, 1);
  });

  it('un tramo a -inf (-144 dB) cuenta como silencio', async () => {
    const pairs = Array(40 * W()).fill(0.5);
    const n = pairs.length * pairNs;
    const curve = L.gainCurve([{ tick: 0, value: 0 }, { tick: 0.5, value: 0 }, { tick: 0.5, value: -144 }], (tk) => tk * n);
    const res = await run(pairs, { muted: { value: false } }, curve);
    expect(res.peakDb).toBeCloseTo(-6.02, 1);
    expect(res.seconds).toBeGreaterThan(0);
  });

  it('un clip sin envolvente (o sin gainControl) da null y se usa la ganancia fija', async () => {
    expect(await L.clipGainCurve({ musical: {} }, {}, {})).toBeNull();
    const clip = { gainControl: { load: async () => {}, automation: { load: async () => {}, breakpoints: [] } } };
    expect(await L.clipGainCurve({ musical: { timeline: { tempoLoaded: true } } }, clip, {})).toBeNull();
  });
});

describe('Bus de cada pista (carpetas de suma)', () => {
  const ch = (id, { folder = null, mode, order = 0, name = id } = {}) => ({
    id, name: { value: name }, folderUid: { value: folder }, order: { value: order }, folderMode: mode ? { value: mode } : undefined,
  });
  it('la carpeta de suma más cercana, pasando por contenedoras; si no, el destino de la salida', () => {
    const drums = ch('drums', { mode: 'summing', name: 'Batería', order: 0 });
    const kit = ch('kit', { folder: 'drums', mode: 'container', order: 1 });
    const kick = ch('kick', { folder: 'kit', order: 2 });
    const voz = { ...ch('voz', { order: 3 }), main: { destination: { value: { name: 'Voces' } } } };
    const tree = Luna.folderTree([drums, kit, kick, voz]);
    expect(L.busName(kick, tree)).toBe('Batería');
    expect(L.busName(voz, tree)).toBe('Voces');
    expect(L.busName(ch('suelta'), tree)).toBe('');
  });
});

describe('Entrada del Apollo (LUNA simulado)', () => {
  it('sigue signalLevelPeak sin sondeo y deja el análisis como estaba al soltar', async () => {
    const engine = new Luna.MockEngine();
    engine.addDevice('Apollo', { inputs: ['MIC/LINE/HIZ 1', 'MIC/LINE 2'] });
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    const seen = [];
    const before = engine.requests.length;
    const w = await L.watchInputLevel(luna, 'in_1', (db) => seen.push(db));
    expect(w.input.name.value).toBe('MIC/LINE/HIZ 1');
    await engine.settled();
    expect(engine.value('/devices/Apollo/inputs/in_1', 'signal_level_analysis_enabled')).toBe(true);
    engine.setInputAnalysis('Apollo', 'in_1', { signalLevelPeak: 0.5 });
    await engine.settled();
    await new Promise((r) => setTimeout(r, 20));
    expect(seen.at(-1)).toBeCloseTo(-6.02, 1);
    expect(engine.requests.slice(before).filter((r) => r.path.endsWith('signal_level_peak'))).toHaveLength(0); // nada de sondeo
    w.release();
    await new Promise((r) => setTimeout(r, 20)); // el SDK envía el apagado tras soltar
    await engine.settled();
    expect(engine.value('/devices/Apollo/inputs/in_1', 'signal_level_analysis_enabled')).toBe(false);
  });

  it('si el análisis ya estaba encendido (LUNA u otro cliente), lo deja encendido', async () => {
    const engine = new Luna.MockEngine();
    engine.addDevice('Apollo', { inputs: ['MIC/LINE/HIZ 1'] });
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    await luna.raw.set('/devices/Apollo/inputs/in_1/signal_level_analysis_enabled', true);
    const w = await L.watchInputLevel(luna, 'in_1', () => {});
    w.release();
    await new Promise((r) => setTimeout(r, 20));
    await engine.settled();
    expect(engine.value('/devices/Apollo/inputs/in_1', 'signal_level_analysis_enabled')).toBe(true);
  });

  it('una entrada que no existe: input null, release no falla', async () => {
    const engine = new Luna.MockEngine();
    engine.addDevice('Apollo', { inputs: ['In 1'] });
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    const w = await L.watchInputLevel(luna, 'nope', () => {});
    expect(w.input).toBeNull();
    expect(() => w.release()).not.toThrow();
  });
});

describe('Barras del medidor (mono / estéreo)', () => {
  it('mono: una; estéreo o más canales: dos; sin formato, según los flujos del medidor', () => {
    expect(L.meterChannels({ stemFormat: { value: 'mono' } })).toBe(1);
    expect(L.meterChannels({ stemFormat: { value: 'stereo' } })).toBe(2);
    expect(L.meterChannels({ stemFormat: { value: '5.1' } })).toBe(2);
    expect(L.meterChannels({ stemFormat: { value: undefined }, meter: { streams: 2 } })).toBe(2);
    expect(L.meterChannels({})).toBe(1);
  });

  it('con LUNA simulado: pista mono, pista estéreo y bus', async () => {
    const engine = new Luna.MockEngine();
    engine.addSession('abc', { name: 'Demo' });
    engine.addTrack('abc', 'voz', { name: 'Voz', stemFormat: 'mono' });
    engine.addTrack('abc', 'pad', { name: 'Pad', stemFormat: 'stereo' });
    engine.addBus('abc', 'rev', { name: 'Reverb', busType: 'aux', stemFormat: 'stereo' });
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    const s = await luna.session();
    await s.tracks.load();
    await s.buses.load();
    expect(L.meterChannels(s.tracks.byId('voz'))).toBe(1);
    expect(L.meterChannels(s.tracks.byId('pad'))).toBe(2);
    expect(L.meterChannels(s.buses.items.find((b) => b.id === 'rev'))).toBe(2);
  });
});

describe('Trim del máster', () => {
  it('Estándar: rango -15…-10 dBFS; fuera, al centro (-12,5)', () => {
    expect(L.masterRange(P('standard'))).toEqual({ min: -15, max: -10 });
    expect(L.masterProposal(-8, 0, P('standard'))).toEqual({ target: -12.5, trim: -4.5, delta: -4.5, clamped: false });
    expect(L.masterProposal(-20, -2, P('standard'))).toEqual({ target: -12.5, trim: 5.5, delta: 7.5, clamped: false });
    expect(L.masterProposal(-12, 0, P('standard'))).toBeNull();
  });
  it('Mezcla y máster: -6…-3; el trim actual cuenta', () => {
    expect(L.masterProposal(-10.2, -1, P('mixmaster'))).toEqual({ target: -4.5, trim: 4.7, delta: 5.7, clamped: false });
    expect(L.masterProposal(-4, 0, P('mixmaster'))).toBeNull();
  });
  it('Trim por pista (sin rango propio): solo si pasa del rojo, hasta -6', () => {
    expect(L.masterProposal(-2, 0, P('trim'))).toEqual({ target: -6, trim: -4, delta: -4, clamped: false });
    expect(L.masterProposal(-20, 0, P('trim'))).toBeNull();
  });
  it('sin medida (no ha sonado) o sin trim: sin propuesta; el trim máximo se respeta', () => {
    expect(L.masterProposal(-Infinity, 0, P('standard'))).toBeNull();
    expect(L.masterProposal(-8, undefined, P('standard'))).toBeNull();
    expect(L.masterProposal(-40, 10, P('standard'))).toMatchObject({ trim: 12, delta: 2, clamped: true });
  });
  it('se aplica al trim L y R del máster en un paso de deshacer (LUNA simulado)', async () => {
    const engine = new Luna.MockEngine();
    engine.addSession('abc', { name: 'Demo' });
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    const s = await luna.session();
    await s.buses.load();
    const m = s.master;
    for (const side of ['left', 'right']) engine.addNode(`${m.path}/controls/input_trim_${side}`, {
      properties: { uid: `t_${side}`, name: `input_trim_${side}`, control_type: `input_trim_${side}`, value: 0, real_value: 0,
        initialized: true, touch_count: 0, real_values: [], string_values: [], taper: '+12' },
      commands: { set_touch: () => null },
    });
    await engine.settled();
    await m.controls.load();
    expect(L.trimControls(m)).toHaveLength(2);
    const before = engine.requests.length;
    expect(await L.applyTrims(s, [{ track: m, trim: -4.5 }], 'GS máster')).toBe(1);
    await engine.settled();
    expect(engine.value(`${m.path}/controls/input_trim_left`, 'real_value')).toBe(-4.5);
    expect(engine.value(`${m.path}/controls/input_trim_right`, 'real_value')).toBe(-4.5);
    expect(engine.requests.slice(before).filter((r) => r.path.endsWith('begin_transaction'))).toHaveLength(1);
  });
});

describe('Entradas de cualquier interfaz', () => {
  it('lista las entradas de todos los dispositivos en línea, con su dispositivo', async () => {
    const engine = new Luna.MockEngine();
    engine.addDevice('Apollo', { inputs: ['MIC/LINE/HIZ 1', 'MIC/LINE 2'] });
    engine.addDevice('Scarlett', { inputs: ['Input 1', 'Input 2'], stemFormat: 'stereo' });
    engine.addDevice('Viejo', { inputs: ['In'], online: false });
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    const ins = await L.listInputs(luna);
    expect(ins.map((i) => `${i.device}/${i.name}`)).toEqual(expect.arrayContaining(['Apollo/MIC/LINE/HIZ 1', 'Apollo/MIC/LINE 2', 'Scarlett/Input 1', 'Scarlett/Input 2']));
    expect(ins.some((i) => i.device === 'Viejo')).toBe(false);
    // y se puede seguir el nivel de una entrada que no es del Apollo
    const seen = [];
    const inp = ins.find((i) => i.name === 'Input 2');
    const w = await L.watchInputLevel(luna, inp.key, (db) => seen.push(db));
    expect(w.input.name.value).toBe('Input 2');
    engine.setInputAnalysis('Scarlett', inp.uid, { signalLevelPeak: 0.25 });
    await engine.settled();
    await new Promise((r) => setTimeout(r, 20));
    expect(seen.at(-1)).toBeCloseTo(-12.04, 1);
    w.release();
  });
});

describe('Clips con time-stretch', () => {
  it('si el render estirado no tiene vista general, mide el archivo original', async () => {
    const pairNs = Luna.OVERVIEW_PAIR_NS;
    const pairs = Array(20 * L.windowPairs()).fill(0.25); // -12 dBFS
    const render = { id: 'render' };
    const orig = { id: 'orig' };
    const read = [];
    const res = await L.analyzeTrack({ playlistFor: () => ({ clips: { load: async () => {}, items: [{ muted: { value: false }, gain: { value: 0 } }] } }) }, {}, {
      audioOf: () => ({ source: render, startNs: 0, stopNs: 2 * pairs.length * pairNs, stretched: true }),
      originalAudioOf: () => ({ source: orig, startNs: 0, stopNs: pairs.length * pairNs, stretched: false }),
      readPage: async (src, index, count) => {
        read.push(src.id);
        if (src === render) return undefined; // como LUNA: el render no tiene vista general
        const sl = pairs.slice(index, index + count);
        return { count: sl.length, channels: [{ min: sl.map((v) => -v), max: sl }] };
      },
      gainCurveOf: async (_c, _a, opts) => { expect(opts.original).toBe(true); return null; },
    });
    expect(read[0]).toBe('render');
    expect(read.slice(1).every((x) => x === 'orig')).toBe(true);
    expect(res.peakDb).toBeCloseTo(-12.04, 1);
  });

  it('si el render sí tiene vista general, se usa el render', async () => {
    const pairNs = Luna.OVERVIEW_PAIR_NS;
    const pairs = Array(10 * L.windowPairs()).fill(0.5);
    const render = { id: 'render' };
    const read = new Set();
    const res = await L.analyzeTrack({ playlistFor: () => ({ clips: { load: async () => {}, items: [{ muted: { value: false } }] } }) }, {}, {
      audioOf: () => ({ source: render, startNs: 0, stopNs: pairs.length * pairNs, stretched: true }),
      originalAudioOf: () => { throw new Error('no debería pedir el original'); },
      readPage: async (src, index, count) => { read.add(src.id); const sl = pairs.slice(index, index + count); return { count: sl.length, channels: [{ min: sl, max: sl }] }; },
      gainCurveOf: async () => null,
    });
    expect([...read]).toEqual(['render']);
    expect(res.peakDb).toBeCloseTo(-6.02, 1);
  });
});

describe('Preset Personalizado', () => {
  const an = (peakDb) => ({ clips: 1, peakDb, rmsDb: peakDb - 8, noiseDb: -90, seconds: 10 });
  it('aparece al final de los presets, con los valores de partida', () => {
    L.setCustomValues(null);
    const ids = L.presets().map((p) => p.id);
    expect(ids).toEqual(['trim', 'standard', 'kickbass', 'mixmaster', 'custom']);
    expect(L.preset('custom')).toMatchObject({ pista_pico_objetivo_dBFS: -14, tolerancia_dB: 3, headroom_total_min_dB: 10, headroom_total_max_dB: 15, bus_headroom_dB: 3 });
    expect(L.defaultPresetId()).toBe('standard');
  });
  it('limpia lo que escribe el usuario: límites, medios dB, coma decimal, vacíos y máx ≤ mín', () => {
    const v = L.sanitizeCustom({ pista_pico_objetivo_dBFS: '-18,3', tolerancia_dB: 20, headroom_total_min_dB: 12, headroom_total_max_dB: 8, bus_headroom_dB: '' });
    expect(v).toEqual({ pista_pico_objetivo_dBFS: -18.5, tolerancia_dB: 6, headroom_total_min_dB: 12, headroom_total_max_dB: 13, bus_headroom_dB: 3 });
    expect(L.sanitizeCustom({ pista_pico_objetivo_dBFS: 'abc', headroom_total_min_dB: 24, headroom_total_max_dB: 2 })).toMatchObject({ pista_pico_objetivo_dBFS: -14, headroom_total_min_dB: 24, headroom_total_max_dB: 25 });
  });
  it('su objetivo y su tolerancia mandan en el diagnóstico, los avisos y el máster', () => {
    L.setCustomValues({ pista_pico_objetivo_dBFS: -18, tolerancia_dB: 1, headroom_total_min_dB: 12, headroom_total_max_dB: 18 });
    const p = L.preset('custom');
    expect(L.classify({ analysis: an(-18.5), trimDb: 0 }, p).state).toBe('inBand');
    const r = L.classify({ analysis: an(-16), trimDb: 0 }, p); // con ±3 estaría dentro; con ±1, no
    expect(r.state).toBe('high');
    expect(r.proposal).toEqual({ trim: -2, delta: -2 });
    expect(L.summary([{ result: r }], p).above).toBe(1);
    expect(L.masterRange(p)).toEqual({ min: -18, max: -12 });
    expect(L.masterProposal(-10, 0, p)).toMatchObject({ target: -15, delta: -5 });
    expect(L.busState(-2, p).color).toBe('red'); // margen 3 dB
  });
  it('objetivos con medios dB', () => {
    L.setCustomValues({ pista_pico_objetivo_dBFS: -14.5, tolerancia_dB: 2.5 });
    const rows = Object.fromEntries(L.objectives(L.preset('custom'), (x, d) => x.toFixed(d)).map((o) => [o.key, o.value]));
    expect(rows.objRef).toBe('-14.5 dBFS');
    expect(rows.objTol).toBe('±2.5 dB');
    expect(rows.objHeadroom).toBe('10–15 dB');
    L.setCustomValues(null);
  });
  it('los presets fijos siguen con la tolerancia común (±3)', () => {
    expect(L.tolerance(L.preset('standard'))).toBe(3);
    expect(L.classify({ analysis: an(-11.5), trimDb: 0 }, L.preset('standard')).state).toBe('inBand');
  });
});

describe('Pico o VU (9-12-2026)', () => {
  const P = (id) => L.preset(id);
  it('modo automático por el nombre: batería → Pico; voces, bajo… → VU', () => {
    for (const n of ['Kick In', 'Snare Top', 'OH L', 'Toms', 'Bombo', 'Caja', 'Room', 'Perc 2']) expect(L.autoMode(n)).toBe('peak');
    for (const n of ['Lead Vox', 'Bass DI', 'Guitarra', 'Piano', 'Pad', 'Coros']) expect(L.autoMode(n)).toBe('vu');
  });
  it('VU ≈: un seno de −18 dBFS de pico da 0 VU (máximo de 300 ms, antes de la corrección de −1 dB)', () => {
    const acc = L.createAccumulator(20);
    const p = Luna.dbToGain(-18);
    for (let i = 0; i < 20 * 30; i++) L.addPair(acc, p);
    const r = L.accResult(acc);
    expect(r.vuDb - L.VU_CORR_DB).toBeCloseTo(-18, 1);
    expect(L.classify({ analysis: { clips: 1, ...r }, trimDb: 0, mode: 'vu' }, P('standard')).vuNow).toBeCloseTo(L.VU_CORR_DB, 1);
  });
  it('VU: lleva la aguja máxima a 0 VU; si eso pasa el pico de −6 dBFS, se queda en el techo', () => {
    const an = (peakDb, vuDb) => ({ clips: 1, peakDb, vuDb, rmsDb: vuDb - 3, noiseDb: -100 });
    const r = L.classify({ analysis: an(-20, -30), trimDb: 0, mode: 'vu' }, P('standard'));
    expect(r.proposal.trim).toBeCloseTo(12, 5); expect(r.limited).toBe(false);
    const r2 = L.classify({ analysis: an(-10, -30), trimDb: 0, mode: 'vu' }, P('standard'));
    expect(r2.proposal.trim).toBeCloseTo(4, 5); expect(r2.limited).toBe(true);
    // El mismo audio por Pico va al objetivo del preset (−14).
    expect(L.classify({ analysis: an(-20, -30), trimDb: 0, mode: 'peak' }, P('standard')).proposal.trim).toBeCloseTo(6, 5);
  });
  it('sin dato de VU (análisis antiguo) mide por Pico', () => {
    expect(L.classify({ analysis: { clips: 1, peakDb: -20, rmsDb: -30, noiseDb: -100 }, trimDb: 0, mode: 'vu' }, P('standard')).mode).toBe('peak');
  });
});

describe('Nombres cortos de batería (29-12-2026)', () => {
  it('BD IN_03, HH_03, OVH_HH (guion bajo) → Pico y batería', () => {
    for (const n of ['BD IN_03', 'BD OUT_03', 'HH_03', 'OVH_HH']) { expect(L.autoMode(n), n).toBe('peak'); expect(L.kbRole(n), n).toBeTruthy(); }
    for (const n of ['Abduction', 'Bdrop', 'ACC_C_01']) expect(L.autoMode(n), n).toBe('vu');
  });
  it('SnT, SnB, Rack, Floor, OHS, Hat, SD, FT → Pico y papel de batería', () => {
    for (const n of ['3 SnT.e_01', '4 SnB.e_01', '5 Rack.e_01', '6 Floor.e_01', '7 OHS.e_01.L', '9 Hat.e_01', 'SD', 'FT']) {
      expect(L.autoMode(n), n).toBe('peak'); expect(L.kbRole(n), n).toBe('drum');
    }
    for (const n of ['Lead Vox', 'Bass DI', 'Synth', 'Shaker Track', 'What Now']) expect(L.kbRole(n), n).not.toBe('drum');
  });
});

describe('Graves sostenidos (29-12-2026)', () => {
  const P = (id) => L.preset(id);
  const an = (peakDb, vuDb) => ({ clips: 1, peakDb, vuDb, rmsDb: vuDb - 3, noiseDb: -100 });
  it('modo automático: órgano, B3, sub… → Graves; batería sigue en Pico; bajo y pad en VU', () => {
    for (const n of ['B3', 'Hammond L', 'Organ', 'Órgano', 'Leslie Lo', 'Sub', 'Sub Bass', 'Drone']) expect(L.autoMode(n)).toBe('low');
    for (const n of ['Sub Kick', 'Kick In']) expect(L.autoMode(n)).toBe('peak');
    for (const n of ['Bass DI', 'Pad', 'Subtitle Vox', '45 Horn Sub.cm_01.L', 'Vox Sub', 'Strings Sub']) expect(L.autoMode(n), n).toBe('vu');
    expect(L.autoMode('25 Organs_01')).toBe('low');
  });
  it('el clic pasa por los tres modos', () => {
    expect([L.nextMode('peak'), L.nextMode('vu'), L.nextMode('low')]).toEqual(['vu', 'low', 'peak']);
  });
  it('entre −7 y −2 VU está bien: no propone nada (en VU propondría subir a 0)', () => {
    const r = L.classify({ analysis: an(-14, -24), trimDb: 0, mode: 'low' }, P('standard')); // −6 VU
    expect(r.state).toBe('inBand'); expect(r.proposal).toBe(null);
    expect(L.classify({ analysis: an(-14, -24), trimDb: 0, mode: 'vu' }, P('standard')).proposal.trim).toBeCloseTo(6, 5);
  });
  it('por encima se baja a −2 VU; muy bajo se sube solo hasta −7 VU', () => {
    const hot = L.classify({ analysis: an(-8, -14), trimDb: 0, mode: 'low' }, P('standard')); // +4 VU
    expect(hot.state).toBe('high'); expect(hot.proposal.trim).toBeCloseTo(-6, 5);
    const low = L.classify({ analysis: an(-25, -32), trimDb: 0, mode: 'low' }, P('standard')); // −14 VU
    expect(low.state).toBe('lowClean'); expect(low.proposal.trim).toBeCloseTo(7, 5);
  });
  it('la banda sigue a la calibración del VU (−14 dBFS = 0 VU)', () => {
    L.setVuRef(-14);
    try { expect(L.classify({ analysis: an(-14, -24), trimDb: 0, mode: 'low' }, P('standard')).proposal.trim).toBeCloseTo(3, 5); }
    finally { L.setVuRef(null); }
  });
  it('sin dato de VU mide por Pico', () => {
    expect(L.classify({ analysis: { clips: 1, peakDb: -20, rmsDb: -30, noiseDb: -100 }, trimDb: 0, mode: 'low' }, P('standard')).mode).toBe('peak');
  });
});

describe('Preset «Bombo y bajo»', () => {
  // Pista sintética: un tono de amplitud `amp` que suena en los tramos de `beats` (en negras).
  const tl = (amp, beats) => {
    const t = L.createTimeline(); L.timelineRate(t, 2 * Luna.TICKS_PER_BEAT); // 120 BPM
    for (const b of beats) for (let k = 0; k < 400; k++) L.timelineAdd(t, b * Luna.TICKS_PER_BEAT + (k / 400) * Luna.TICKS_PER_BEAT, amp);
    return t;
  };
  const beats = Array.from({ length: 32 }, (_, i) => i);
  const row = (id, name, amp, peakDb, trimDb = 0) => ({ id, name, trimDb, excluded: false, analysis: { peakDb, timeline: tl(amp, beats) } });
  const P = { kick_vu: -7, kickbass_vu: -5 };
  it('papeles por el nombre', () => {
    expect(['Kick In', 'Bombo', 'Snare Top', 'OH L', 'Bass DI', 'Bajo amp', 'Shaker', 'Voz'].map(L.kbRole)).toEqual(['kick', 'kick', 'drum', 'drum', 'bass', 'bass', null, null]);
  });
  it('la suma de dos pistas iguales sube 3 dB', () => {
    const a = tl(0.1, beats);
    expect(L.vuTogether([{ timeline: a, gainDb: 0 }, { timeline: a, gainDb: 0 }]) - L.vuTogether([{ timeline: a, gainDb: 0 }])).toBeCloseTo(3.01, 1);
  });
  it('batería con un mismo cambio hasta −7 VU; bajo hasta bombo + bajo −5 VU', () => {
    L.setVuRef(-18);
    const rows = [row('k', 'Kick', 0.2, -20), row('s', 'Snare', 0.3, -16, 2), row('b', 'Bass', 0.05, -30)];
    const pl = L.kickBassPlan(rows, P);
    expect(pl.kickVu).toBeCloseTo(-7, 0);
    expect(pl.togetherVu).toBeCloseTo(-5, 0);
    expect(pl.want.get('s') - 2).toBeCloseTo(pl.want.get('k'), 5); // la caja se mueve lo mismo que el bombo
    expect(pl.limited.size).toBe(0);
  });
  it('con calibración −14 todo queda 4 dB más alto', () => {
    const rows = [row('k', 'Kick', 0.2, -20), row('b', 'Bass', 0.05, -30)];
    L.setVuRef(-18); const a = L.kickBassPlan(rows, P);
    L.setVuRef(-14); const b = L.kickBassPlan(rows, P);
    L.setVuRef(null);
    expect(b.want.get('k') - a.want.get('k')).toBeCloseTo(4, 1);
    expect(b.want.get('b') - a.want.get('b')).toBeCloseTo(4, 1);
  });
  it('el pico manda: la batería no pasa del techo', () => {
    const pl = L.kickBassPlan([row('k', 'Kick', 0.02, -30), row('o', 'Overhead', 0.01, -8)], P);
    expect(pl.want.get('o')).toBeCloseTo(L.peakCeiling() + 8, 5);
    expect(pl.limited.has('k')).toBe(true);
  });
  it('sin bombo no hay plan; classify obedece al plan', () => {
    expect(L.kickBassPlan([row('b', 'Bass', 0.05, -30)], P)).toBeNull();
    const r = L.classify({ analysis: { clips: 1, peakDb: -20, vuDb: -25, rmsDb: -26, noiseDb: -90 }, trimDb: 0, mode: 'peak', want: -4 }, L.preset('kickbass'));
    expect(r.proposal.trim).toBe(-4);
  });
  it('un cambio del plan menor que la tolerancia también se propone (bajo «sin cambio» en Money Gallardo)', () => {
    const r = L.classify({ analysis: { clips: 1, peakDb: -13, vuDb: -14, rmsDb: -27, noiseDb: -90 }, trimDb: 0, mode: 'vu', want: -1.6 }, L.preset('kickbass'));
    expect(r.state).toBe('high'); expect(r.proposal.delta).toBe(-1.6);
    const same = L.classify({ analysis: { clips: 1, peakDb: -13, vuDb: -14, rmsDb: -27, noiseDb: -90 }, trimDb: -1.6, mode: 'vu', want: -1.6 }, L.preset('kickbass'));
    expect(same.state).toBe('inBand');
  });
});
