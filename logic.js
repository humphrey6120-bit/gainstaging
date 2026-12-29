// Gain Staging: lógica sin DOM, para poder probarla con Luna.MockEngine.
//
// Qué se mide y de dónde (comprobado en LUNA 3.1.2, 2026-11-26):
// - Pico, nivel medio (≈RMS) y ruido de cada pista: del AUDIO de sus clips (source.overview: mín/máx
//   cada 125 muestras), con la ganancia de clip: la envolvente si el clip la tiene (clip.gainControl,
//   evaluada con Luna.clipGainAt como LUNA), si no la ganancia fija. Sin reproducir. El pico es exacto; el RMS y el ruido
//   son estimaciones (el SDK no da RMS).
// - El trim de entrada (input_trim_mono, o _left/_right en estéreo) va ANTES de cinta, plug-ins y fader,
//   así que el nivel tras el trim = nivel del archivo + trim.
// - Medidores en vivo (pistas, buses, máster): valor 0..1 que NO es lineal. Calibrado con tonos:
//   de 0 a -20 dBFS, medidor = 1 + dB/33 (exacto); por debajo cambia de pendiente (orientativo).
//   El medidor va DESPUÉS de los plug-ins y solo envía datos cuando el valor cambia.
// - Entrada del Apollo: signalLevelPeak de la entrada del dispositivo, con input.watchAnalysis('signal_level')
//   (LUNA lo envía al cambiar; el SDK enciende el análisis solo si estaba apagado y lo deja como estaba).
// - Bus de cada pista: la carpeta de suma donde LUNA la suma (Luna.folderTree), si no el destino de su salida.

const AddOnLogic = {
  // ---------- Conversión ----------
  // Lineal ↔ dB: Luna.gainToDb y Luna.dbToGain (con el suelo de -144 dB de LUNA).

  /** Medidor de LUNA (0..1) → dBFS. Exacto de 0 a -20 dBFS; por debajo, tramos medidos (orientativo). */
  meterToDb(v) {
    if (!(v > 0)) return -Infinity;
    if (v >= 13 / 33) return 33 * (v - 1);                       // 0 … -20 dBFS: 1/33 por dB
    if (v >= 8 / 33) return -20 + (v - 13 / 33) * 66;            // -20 … -30: 1/66 por dB
    if (v >= 4.8 / 33) return -30 + (v - 8 / 33) * (33 / 0.32);  // -30 … -40
    return -60 + (v / (4.8 / 33)) * 20;                          // -40 … -60 (hasta 0)
  },

  /** dBFS → posición del medidor de LUNA (0..1), inversa de meterToDb. */
  dbToMeter(db) {
    if (!Number.isFinite(db) || db <= -60) return 0;
    if (db >= -20) return Math.min(1.2, 1 + db / 33);
    if (db >= -30) return 13 / 33 + (db + 20) / 66;
    if (db >= -40) return 8 / 33 + ((db + 30) * 0.32) / 33;
    return ((db + 60) / 20) * (4.8 / 33);
  },

  /**
   * Cuántas barras dibuja el medidor de una pista o bus: 1 si es mono, 2 si es estéreo (o más canales).
   * Del formato del canal (stem_format); si aún no se sabe, de los flujos del medidor.
   */
  meterChannels(channel) {
    const st = channel?.stemFormat?.value;
    if (st === 'mono') return 1;
    if (st) return 2;
    return (channel?.meter?.streams ?? 1) >= 2 ? 2 : 1;
  },

  /** Lectura de signalLevelPeak de una entrada: lineal 0..1; -144 (o cualquier negativo ≤ -144) = sin resultado. */
  inputPeakToDb(v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return -Infinity;
    if (v < 0) return v <= -144 ? -Infinity : v;
    return Luna.gainToDb(v);
  },

  /**
   * Las entradas de audio de todos los dispositivos que LUNA usa (Apollo, o cualquier interfaz por Core
   * Audio / ASIO): [{ key, uid, name, device, stemFormat }], por dispositivo y en el orden de LUNA. Se
   * saltan los dispositivos fuera de línea. key = "<dispositivo>/<entrada>" la identifica sin ambigüedad.
   */
  async listInputs(luna) {
    await luna.devices.load();
    const out = [];
    for (const d of luna.devices.items) {
      if (d.online?.value === false) continue;
      await d.inputs.load().catch(() => {});
      for (const i of d.inputs.items) out.push({ key: `${d.id}/${i.id}`, uid: i.id, name: i.name.value ?? i.id, device: d.name?.value ?? d.id, stemFormat: i.stemFormat?.value });
    }
    return out;
  },

  /**
   * Sigue el nivel de una entrada de dispositivo (key "<dispositivo>/<entrada>" de listInputs, o solo el
   * uid de la entrada, como se guardaba antes): enciende su análisis de
   * nivel con watchAnalysis('signal_level') y llama a onDb(dB) cada vez que LUNA envía un pico nuevo.
   * Devuelve { input, release } (input null si no existe). release() deja de escuchar y suelta el
   * análisis: el SDK solo lo apaga si lo encendió él, así no pisa a LUNA ni a otros clientes.
   */
  async watchInputLevel(luna, key, onDb) {
    const [devId, uid] = key.includes('/') ? key.split('/') : [null, key];
    await luna.devices.load();
    for (const d of luna.devices.items) {
      if (devId && d.id !== devId) continue;
      await d.inputs.load();
      const input = d.inputs.items.find((i) => i.id === uid);
      if (!input) continue;
      const hold = input.watchAnalysis('signal_level');
      const off = input.signalLevelPeak.onChange(() => onDb(AddOnLogic.inputPeakToDb(input.signalLevelPeak.value)));
      const release = () => { off(); hold.release(); };
      try {
        await hold.ready;
      } catch (e) {
        release();
        throw e;
      }
      return { input, release };
    }
    return { input: null, release: () => {} };
  },

  // ---------- Presets ----------
  config: () => globalThis.GS_CONFIG,
  /** Los presets fijos de presets.js y, al final, "Personalizado" con los valores del usuario. */
  presets: () => [...AddOnLogic.config().presets, AddOnLogic.customPreset()],

  // ---------- Preset personalizado ----------
  _custom: null,

  /**
   * Limpia unos valores personalizados: cada campo a número, dentro de sus límites y redondeado a 0,5 dB;
   * lo que falte o no sea número toma el valor de partida. El headroom máximo queda al menos 1 dB por
   * encima del mínimo.
   */
  sanitizeCustom(values) {
    const { defaults, limits } = AddOnLogic.config().custom;
    const out = {};
    for (const [k, def] of Object.entries(defaults)) {
      const raw = values?.[k];
      const v = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.replace(',', '.')) : NaN;
      const [lo, hi] = limits[k];
      out[k] = Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v * 2) / 2)) : def;
    }
    if (out.headroom_total_max_dB < out.headroom_total_min_dB + 1) {
      out.headroom_total_max_dB = Math.min(limits.headroom_total_max_dB[1], out.headroom_total_min_dB + 1);
      out.headroom_total_min_dB = Math.min(out.headroom_total_min_dB, out.headroom_total_max_dB - 1);
    }
    return out;
  },

  setCustomValues(values) { AddOnLogic._custom = AddOnLogic.sanitizeCustom(values); return AddOnLogic._custom; },
  customValues: () => AddOnLogic._custom ?? AddOnLogic.sanitizeCustom(null),
  customPreset: () => ({ id: 'custom', nameKey: 'presetCustom', custom: true, ...AddOnLogic.customValues() }),

  /** Tolerancia de un preset: la suya (Personalizado) o la común. */
  tolerance: (preset) => preset?.tolerancia_dB ?? AddOnLogic.config().common.tolerancia_dB,
  defaultPresetId: () => (AddOnLogic.presets().find((p) => p.default) ?? AddOnLogic.presets()[0]).id,
  preset: (id) => AddOnLogic.presets().find((p) => p.id === id) ?? AddOnLogic.presets().find((p) => p.default),

  /** Pico objetivo por pista para un preset. */
  targetPeak(preset) {
    return preset.pista_pico_objetivo_dBFS ?? AddOnLogic.config().common.referencia_pico_dBFS;
  },

  /** Filas de "Objetivos" para la pantalla: [{ key, value }] con value ya como texto (dB). */
  objectives(preset, fmt = (x) => String(x)) {
    const f = (x) => fmt(x, Number.isInteger(x) ? 0 : 1); // -14 → "-14", -14.5 → "-14,5"
    const c = AddOnLogic.config().common;
    const rows = [
      { key: 'objRef', value: `${f(AddOnLogic.targetPeak(preset))} dBFS` },
      { key: 'objTol', value: `±${f(AddOnLogic.tolerance(preset))} dB` },
    ];
    if (preset.bus_headroom_dB != null) rows.push({ key: 'objBusHr', value: `${f(preset.bus_headroom_dB)} dB` });
    if (preset.headroom_total_min_dB != null) rows.push({ key: 'objHeadroom', value: `${f(preset.headroom_total_min_dB)}–${f(preset.headroom_total_max_dB)} dB` });
    if (preset.mezcla_pico_min_dBFS != null) rows.push({ key: 'objMixPeak', value: `${fmt(preset.mezcla_pico_min_dBFS, 0)} … ${fmt(preset.mezcla_pico_max_dBFS, 0)} dBFS` });
    if (preset.master_limitador_reduccion_dB != null) rows.push({ key: 'objLimiter', value: `${fmt(preset.master_limitador_reduccion_dB, 1)} dB` });
    if (preset.kick_vu != null) rows.push({ key: 'objKick', value: `${fmt(preset.kick_vu, 0)} VU · ${fmt(preset.kickbass_vu, 0)} VU` });
    rows.push({ key: 'objVu', value: `0 VU = ${fmt(AddOnLogic.vuRef(), 0)} dBFS · ≤ ${fmt(AddOnLogic.peakCeiling(), 0)} dBFS` });
    rows.push({ key: 'objSnr', value: `${fmt(c.snr_minima_para_subir_dB, 0)} dB` });
    rows.push({ key: 'objFaders', value: preset.faders_referencia === 'unidad' ? 'valFadersUnity' : 'valFadersFree' });
    rows.push({ key: 'objCorrection', value: 'valCorrection' });
    return rows;
  },

  /** Semáforo de un pico: 'green' | 'amber' | 'red' | 'none'. */
  light(db) {
    const c = AddOnLogic.config().common;
    if (!Number.isFinite(db)) return 'none';
    if (db >= c.semaforo_rojo_dBFS) return 'red';
    if (db >= c.semaforo_ambar_dBFS) return 'amber';
    return 'green';
  },

  // ---------- Análisis del audio (sin reproducir) ----------
  /** Ventana para RMS y ruido: ~50 ms en pares de la vista general. */
  windowPairs() {
    const pairNs = Luna.OVERVIEW_PAIR_NS ?? (125 / 48000) * 1e9;
    return Math.max(1, Math.round(50e6 / pairNs));
  },

  createAccumulator(windowPairs = AddOnLogic.windowPairs()) {
    return { windowPairs, peak: 0, n: 0, winPeak: 0, winEnergy: 0, windows: [], energies: [] };
  },

  /** Añade un par (pico de un bloque de 125 muestras, lineal, ya con la ganancia de clip). */
  addPair(acc, p) {
    if (p > acc.peak) acc.peak = p;
    if (p > acc.winPeak) acc.winPeak = p;
    acc.winEnergy += (p * p) / 2; // aproximación: bloque como seno de ese pico
    if (++acc.n >= acc.windowPairs) AddOnLogic.closeWindow(acc);
  },

  closeWindow(acc) {
    if (acc.n > 0) {
      acc.windows.push(acc.winPeak);
      acc.energies.push(acc.winEnergy / acc.n);
    }
    acc.n = 0;
    acc.winPeak = 0;
    acc.winEnergy = 0;
  },

  /**
   * Resultado: { peakDb (exacto), rmsDb (≈, ventanas por encima de -60 dBFS), noiseDb (≈, percentil 5
   * de las ventanas que no son silencio digital), seconds }.
   */
  accResult(acc) {
    AddOnLogic.closeWindow(acc);
    const gate = Luna.dbToGain(-60);
    let e = 0;
    let k = 0;
    acc.windows.forEach((w, i) => { if (w >= gate) { e += acc.energies[i]; k++; } });
    const live = acc.windows.filter((w) => w > 1e-6).sort((a, b) => a - b); // fuera el silencio digital
    const p5 = live.length ? live[Math.floor(live.length * 0.05)] : 0;
    const median = live.length ? live[Math.floor(live.length / 2)] : 0;
    // Solo es "ruido" si hay tramos tranquilos de verdad (20 dB por debajo de lo típico). En material
    // continuo (una mezcla, un pad) el tramo más bajo es música: ruido no medible (NaN).
    const noise = live.length && p5 < median * Luna.dbToGain(-20) ? p5 : live.length ? NaN : 0;
    const winSec = (acc.windowPairs * (Luna.OVERVIEW_PAIR_NS ?? (125 / 48000) * 1e9)) / 1e9;
    // VU ≈: energía media en 300 ms (6 ventanas de 50 ms, el tiempo de integración de un VU), su máximo.
    // En dBFS de un seno de ese pico (+3 dB sobre el RMS): un seno de −18 dBFS da −18 → 0 VU con ref −18.
    const k6 = Math.max(1, Math.round(0.3 / winSec));
    let vuE = 0;
    for (let i = 0, run = 0; i < acc.energies.length; i++) {
      run += acc.energies[i] - (i >= k6 ? acc.energies[i - k6] : 0);
      if (i >= Math.min(k6, acc.energies.length) - 1) vuE = Math.max(vuE, run / Math.min(k6, i + 1));
    }
    return {
      peakDb: Luna.gainToDb(acc.peak),
      vuDb: vuE > 0 ? 10 * Math.log10(vuE) + 10 * Math.log10(2) + AddOnLogic.VU_CORR_DB : -Infinity,
      rmsDb: k ? 10 * Math.log10(e / k) : -Infinity,
      noiseDb: Number.isNaN(noise) ? NaN : Luna.gainToDb(noise),
      seconds: acc.windows.length * winSec,
    };
  },

  /**
   * Envolvente de ganancia de un clip como función del tiempo del archivo: (ns) → dB, o null si el clip
   * no tiene envolvente (entonces suena su ganancia fija). Los puntos de LUNA están en ticks relativos al
   * clip; se pasan a ns del archivo con el mapa de tempo (Luna.audioNsAtTick), así que se evalúan con
   * Luna.clipGainAt sobre ese eje (lineal en dB entre puntos, escalones y extremos como LUNA).
   */
  gainCurve(breakpoints, toNs) {
    if (!breakpoints?.length) return null;
    const pts = breakpoints.map((b) => ({ tick: toNs(b.tick), value: b.value })).sort((a, b) => a.tick - b.tick);
    return (ns) => Luna.clipGainAt(pts, ns);
  },

  /** Lee la envolvente de un clip de LUNA y la devuelve con gainCurve; null si no hay o no se puede leer. */
  async clipGainCurve(session, clip, audio, { original = false } = {}) {
    try {
      const timeline = session.musical?.timeline;
      if (!clip.gainControl || !timeline) return null;
      await clip.gainControl.load();
      await clip.gainControl.automation.load?.();
      const bps = clip.gainControl.automation.breakpoints;
      if (!bps?.length) return null;
      const start = clip.start?.value ?? 0;
      if (original) {
        // Archivo original de un clip estirado: el clip entero (en ticks) cubre el tramo del archivo.
        const span = (clip.stop?.value ?? start) - start;
        if (!(span > 0)) return null;
        return AddOnLogic.gainCurve(bps, (tick) => audio.startNs + (tick / span) * (audio.stopNs - audio.startNs));
      }
      if (!timeline.tempoLoaded) await session.musical.ready();
      return AddOnLogic.gainCurve(bps, (tick) => Luna.audioNsAtTick(timeline, clip, audio, start + tick));
    } catch {
      return null;
    }
  },

  /**
   * Analiza los clips de la pista activa de una pista. { clips, peakDb, rmsDb, noiseDb, seconds }.
   * Un clip con time-stretch suena desde el render estirado de LUNA; si ese render no tiene vista
   * general (pasa en sesiones cuyo tempo no es el de los archivos), se mide su archivo original: el
   * estiramiento cambia el tiempo, no el nivel de pico.
   */
  async analyzeTrack(session, track, {
    readPage = (src, index, count) => src.overview({ index, count }),
    audioOf = (clip) => Luna.clipAudio(clip, session.sources),
    originalAudioOf = (clip) => Luna.clipAudio({ sourceUid: clip.sourceUid?.value, sourceStartNs: clip.sourceStart?.value, sourceStopNs: clip.sourceStop?.value }, session.sources),
    gainCurveOf = (clip, audio, opts) => AddOnLogic.clipGainCurve(session, clip, audio, opts),
  } = {}) {
    const lane = session.playlistFor(track);
    if (!lane) return { clips: 0, peakDb: -Infinity, rmsDb: -Infinity, noiseDb: -Infinity, seconds: 0 };
    await lane.clips.load();
    const acc = AddOnLogic.createAccumulator();
    const pairNs = Luna.OVERVIEW_PAIR_NS ?? (125 / 48000) * 1e9;
    const tl = AddOnLogic.createTimeline();
    let clips = 0;
    for (const c of lane.clips.items) {
      if (c.muted?.value === true) continue;
      let audio = audioOf(c);
      if (!audio) continue;
      clips++;
      const i0of = (au) => Math.max(0, Math.floor(au.startNs / pairNs));
      const i1of = (au) => Math.ceil(au.stopNs / pairNs);
      let original = false;
      let first = await readPage(audio.source, i0of(audio), Math.min(4096, i1of(audio) - i0of(audio))).catch(() => null);
      if (!first?.count && audio.stretched) {
        const orig = originalAudioOf(c);
        if (orig && orig.source !== audio.source) {
          audio = orig;
          original = true;
          first = null;
        }
      }
      const curve = await gainCurveOf(c, audio, { original });
      const fixed = Luna.dbToGain(c.gain?.value ?? 0);
      const i0 = i0of(audio);
      const i1 = i1of(audio);
      // Dónde suena cada bloque en la línea de tiempo (ticks): reparto lineal del clip (exacto con tempo fijo).
      const cs = c.start?.value ?? 0, ce = c.stop?.value ?? cs, span = Math.max(1, i1 - i0);
      const tickOf = Number.isFinite(cs) && ce > cs ? (idx) => cs + ((idx - i0) / span) * (ce - cs) : null;
      if (tickOf) AddOnLogic.timelineRate(tl, (ce - cs) / ((audio.stopNs - audio.startNs) / 1e9));
      for (let idx = i0; idx < i1; idx += 4096) {
        const page = first ?? await readPage(audio.source, idx, Math.min(4096, i1 - idx)).catch(() => null);
        first = null;
        if (!page || !page.count) break;
        for (let i = 0; i < page.count; i++) {
          let p = 0;
          for (const ch of page.channels) p = Math.max(p, Math.abs(ch.min[i]), Math.abs(ch.max[i]));
          // Con envolvente: la ganancia en el centro del bloque de 125 muestras.
          const gain = curve ? Luna.dbToGain(curve((idx + i + 0.5) * pairNs) ?? 0) : fixed;
          AddOnLogic.addPair(acc, p * gain);
          if (tickOf) AddOnLogic.timelineAdd(tl, tickOf(idx + i), p * gain);
        }
      }
      AddOnLogic.closeWindow(acc); // una ventana no cruza de un clip a otro
    }
    return { clips, ...AddOnLogic.accResult(acc), timeline: tl };
  },

  // ---------- Línea de tiempo (bombo + bajo sumados, preset «Bombo y bajo») ----------
  /** Tramos de 1/16 de negra: energía media de los bloques que caen en cada uno. */
  TL_TICKS: (globalThis.Luna?.TICKS_PER_BEAT ?? 960) / 16,
  createTimeline: () => ({ sum: new Map(), n: new Map(), ticksPerSec: [] }),
  timelineRate(tl, tps) { if (Number.isFinite(tps) && tps > 0) tl.ticksPerSec.push(tps); },
  timelineAdd(tl, tick, p) {
    const b = Math.floor(tick / AddOnLogic.TL_TICKS);
    tl.sum.set(b, (tl.sum.get(b) ?? 0) + (p * p) / 2);
    tl.n.set(b, (tl.n.get(b) ?? 0) + 1);
  },
  /**
   * VU ≈ (en dBFS, como analysis.vuDb) de varias pistas sonando juntas: [{ timeline, gainDb }]. Las energías
   * se suman tramo a tramo (señales distintas: suma de potencias) y se busca el máximo en 300 ms.
   */
  vuTogether(parts) {
    const all = new Map();
    let tps = [];
    for (const { timeline: tl, gainDb } of parts) {
      if (!tl) continue;
      const g = Math.pow(10, (gainDb ?? 0) / 10);
      for (const [b, s] of tl.sum) all.set(b, (all.get(b) ?? 0) + (g * s) / tl.n.get(b));
      tps = tps.concat(tl.ticksPerSec);
    }
    if (!all.size) return -Infinity;
    tps.sort((a, b) => a - b);
    const perSec = tps.length ? tps[Math.floor(tps.length / 2)] : 2 * (globalThis.Luna?.TICKS_PER_BEAT ?? 960);
    const k = Math.max(1, Math.round((0.3 * perSec) / AddOnLogic.TL_TICKS));
    const keys = [...all.keys()].sort((a, b) => a - b), lo = keys[0], hi = keys.at(-1);
    let best = 0, run = 0;
    for (let b = lo; b <= hi; b++) {
      run += (all.get(b) ?? 0) - (b - k >= lo ? all.get(b - k) ?? 0 : 0);
      best = Math.max(best, run / Math.min(k, b - lo + 1));
    }
    return best > 0 ? 10 * Math.log10(best) + 10 * Math.log10(2) + AddOnLogic.VU_CORR_DB : -Infinity;
  },

  /** Papel en el preset «Bombo y bajo»: 'kick' | 'drum' (resto de la batería) | 'bass' | null. */
  KICK_WORDS: /kick|bombo|\bbd\b|bass ?drum/i,
  KIT_WORDS: /kick|bombo|\bbd\b|bass ?drum|snare|caja|redo|\btom|hi-?hat|\bhh\b|charles|\bsn[rtb]?\b|\bsd\b|\bhats?\b|\bohs?\b|\brack|floor|\b(ft|ht|mt)\b|plato|cymbal|crash|ride|overhead|\boh\b|room|drum|bater/i,
  BASS_WORDS: /bass|bajo|\bbs\b|baixo|basse|basso/i,
  kbRole(name) {
    const n = String(name ?? '').replace(/[_.]+/g, ' ');
    if (AddOnLogic.KICK_WORDS.test(n)) return 'kick';
    if (AddOnLogic.KIT_WORDS.test(n)) return 'drum';
    if (AddOnLogic.BASS_WORDS.test(n)) return 'bass';
    return null;
  },

  /**
   * Preset «Bombo y bajo» (método VU con bombo y bajo): toda la batería sube o baja LO MISMO (se conserva el
   * balance de la grabación) hasta que el bombo marque `kick_vu` (−7 VU); luego el bajo, hasta que bombo y
   * bajo juntos marquen `kickbass_vu` (−5 VU). Ninguna pista pasa del techo de pico. rows: [{ id, name,
   * analysis, trimDb, excluded }]. Devuelve { want: Map(id → trim), limited: Set(id), roles: Map(id → papel),
   * kickVu, togetherVu } (VU con los trims propuestos) o null si no hay bombo.
   */
  kickBassPlan(rows, preset) {
    const ref = AddOnLogic.vuRef(), ceil = AddOnLogic.peakCeiling();
    const ok = rows.filter((r) => !r.excluded && r.analysis?.timeline && Number.isFinite(r.analysis.peakDb) && r.trimDb !== undefined);
    const roles = new Map(ok.map((r) => [r.id, AddOnLogic.kbRole(r.name)]).filter(([, v]) => v));
    const of = (role) => ok.filter((r) => roles.get(r.id) === role);
    const kicks = of('kick'), kit = [...kicks, ...of('drum')], basses = of('bass');
    if (!kicks.length) return null;
    const round = (x) => Math.round(x * 10) / 10;
    const vu = (list, d) => AddOnLogic.vuTogether(list.map((r) => ({ timeline: r.analysis.timeline, gainDb: (r.trimDb ?? 0) + (d.get(r) ?? 0) })));
    const want = new Map(), limited = new Set();
    // Batería: un solo cambio para todas.
    const zero = new Map();
    let dk = ref + (preset.kick_vu ?? -7) - vu(kicks, zero);
    const room = Math.min(...kit.map((r) => ceil - (r.analysis.peakDb + r.trimDb)));
    if (dk > room) { dk = room; kit.forEach((r) => limited.add(r.id)); }
    dk = round(dk);
    const dMap = new Map(kit.map((r) => [r, dk]));
    for (const r of kit) want.set(r.id, AddOnLogic.clampTrim(r.trimDb + dk));
    // Bajo: el cambio que deja bombo + bajo en el objetivo (la suma crece con el bajo: bisección).
    if (basses.length) {
      const goal = ref + (preset.kickbass_vu ?? -5);
      const at = (db) => vu([...kicks, ...basses], new Map([...kicks.map((r) => [r, dk]), ...basses.map((r) => [r, db])]));
      let lo = -60, hi = 30;
      if (at(lo) >= goal) hi = lo; // el bombo solo ya llega: el bajo, lo más bajo posible
      for (let i = 0; i < 40 && hi > lo; i++) { const m = (lo + hi) / 2; if (at(m) < goal) lo = m; else hi = m; }
      let db = hi;
      const broom = Math.min(...basses.map((r) => ceil - (r.analysis.peakDb + r.trimDb)));
      if (db > broom) { db = broom; basses.forEach((r) => limited.add(r.id)); }
      db = round(db);
      for (const r of basses) { want.set(r.id, AddOnLogic.clampTrim(r.trimDb + db)); dMap.set(r, db); }
    }
    return { want, limited, roles, kickVu: vu(kicks, dMap) - ref, togetherVu: basses.length ? vu([...kicks, ...basses], dMap) - ref : null };
  },

  // ---------- Trim ----------
  /** Los controles de trim de entrada: uno si la pista es mono, dos (L y R) si es estéreo. */
  trimControls(track) {
    const mono = track.controls.get('input_trim_mono');
    if (mono.real.value !== undefined) return [mono];
    return ['input_trim_left', 'input_trim_right'].map((n) => track.controls.get(n)).filter((c) => c.real.value !== undefined);
  },

  trimDb(track) {
    const v = AddOnLogic.trimControls(track)[0]?.real.value;
    return typeof v === 'number' ? v : undefined;
  },

  clampTrim(db) {
    const c = AddOnLogic.config().common;
    return Math.min(c.trim_max_dB, Math.max(c.trim_min_dB, db));
  },

  /**
   * Nombre del bus al que suma la pista ('' si va directa al máster o sin ruta). Primero la carpeta de
   * suma donde LUNA la suma (tree = Luna.folderTree(session)), aunque esté anidada en carpetas
   * contenedoras; si no está en ninguna, el destino de su salida principal.
   */
  busName(track, tree) {
    const folder = tree?.summingFolder(track);
    if (folder) return folder.name?.value ?? folder.id ?? '';
    const d = track.main?.destination?.value;
    return d?.name ?? track.main?.assignments?.value?.[0]?.name ?? '';
  },

  // ---------- Diagnóstico por pista ----------
  /**
   * row: { analysis, trimDb, excluded }. Devuelve:
   * { state, peakNow, rmsNow, noiseNow, snr, proposal: { trim, delta } | null, clamped, light }
   * state: 'excluded' | 'noAudio' | 'noTrim' | 'inBand' | 'high' | 'lowClean' | 'lowNoisy'
   */
  classify(row, preset) {
    const c = AddOnLogic.config().common;
    const a = row.analysis;
    const trim = row.trimDb ?? 0;
    const mode = (row.mode === 'vu' || row.mode === 'low') && Number.isFinite(a?.vuDb) ? row.mode : 'peak';
    const base = {
      mode,
      vuNow: a && Number.isFinite(a.vuDb) ? a.vuDb + trim - AddOnLogic.vuRef() : -Infinity, // en VU
      peakNow: a ? a.peakDb + trim : -Infinity,
      rmsNow: a ? a.rmsDb + trim : -Infinity,
      noiseNow: a ? a.noiseDb + trim : -Infinity,
      snr: a ? a.peakDb - a.noiseDb : NaN,
      proposal: null,
      clamped: false,
    };
    base.light = AddOnLogic.light(base.peakNow);
    if (row.excluded) return { ...base, state: 'excluded' };
    if (!a || !a.clips || !Number.isFinite(a.peakDb)) return { ...base, state: 'noAudio' };
    if (row.trimDb === undefined) return { ...base, state: 'noTrim' };
    // Pico: el pico de la pista al objetivo del preset. VU: la aguja máxima a 0 VU, sin que el pico pase
    // del techo (con ese margen, los picos entre muestras tampoco llegan a 0 dBFS).
    const vu = mode !== 'peak';
    const target = vu ? AddOnLogic.vuRef() : AddOnLogic.targetPeak(preset);
    const level = vu ? a.vuDb : a.peakDb;
    let want = Math.round((target - level) * 10) / 10;
    let limited = false;
    // Graves sostenidos (órgano, sub…): bien entre −7 y −2 VU. Por encima se baja a −2 VU; por debajo solo
    // se sube hasta −7 VU: los graves gastan mucho margen y no hay que llevarlos a 0 VU.
    if (mode === 'low') {
      const [lo, hi] = AddOnLogic.LOW_BAND_VU;
      const now = a.vuDb + trim - AddOnLogic.vuRef();
      if (!Number.isFinite(row.want) && now >= lo && now <= hi) return { ...base, state: 'inBand' };
      want = Math.round((target + (now > hi ? hi : lo) - level) * 10) / 10;
    }
    if (vu && a.peakDb + want > AddOnLogic.peakCeiling()) { want = Math.round((AddOnLogic.peakCeiling() - a.peakDb) * 10) / 10; limited = true; }
    if (Number.isFinite(row.want)) { want = row.want; limited = !!row.wantLimited; } // preset «Bombo y bajo»: lo decide el plan de grupo
    const diff = want - trim;
    // Graves: su banda ya es su tolerancia. «Bombo y bajo»: el plan de grupo manda; si no, el texto de bombo +
    // bajo diría un VU que la tabla no propone (bajo «sin cambio» con 1–2 dB de diferencia).
    const ownBand = Number.isFinite(row.want) || mode === 'low';
    if (Math.abs(diff) <= (ownBand ? 0.05 : AddOnLogic.tolerance(preset))) return { ...base, state: 'inBand', limited };
    const next = AddOnLogic.clampTrim(want);
    const proposal = { trim: next, delta: Math.round((next - trim) * 10) / 10 };
    if (diff < 0) return { ...base, state: 'high', proposal, clamped: next !== want, limited };
    // Hay que subir: solo si la señal está bastante por encima del ruido.
    if (Number.isFinite(base.snr) && base.snr < c.snr_minima_para_subir_dB) return { ...base, state: 'lowNoisy' };
    return { ...base, state: 'lowClean', proposal, clamped: next !== want, limited };
  },

  // ---------- Pico o VU ----------
  /** La vista general solo da el pico de cada bloque de 125 muestras: la energía sale alta. Medido contra el
   *  RMS real de 300 ms de los WAV (voz +2,0, acústica +1,0, mezcla +0,3 dB): −1 dB deja ±1 dB. */
  VU_CORR_DB: -1,
  /** Nombres de pista que piden medir por pico (batería y percusión); el resto, por VU. */
  PEAK_WORDS: /kick|bombo|\bbd\b|\bkik\b|snare|caja|redo|tom\b|toms|hi-?hat|\bhh\b|charles|\bsn[rtb]?\b|\bsd\b|\bhats?\b|\bohs?\b|\brack|floor|\b(ft|ht|mt)\b|plato|cymbal|crash|ride|overhead|\boh\b|room|drum|bater|perc|clap|palmas|shaker|tambor|pandero|conga|bongo|cajon|cajón|cowbell|808|909/i,

  /** Graves sostenidos que no se suben a 0 VU (órgano, B3, sub, drone); se miden por VU con su propia banda. */
  LOW_WORDS: /\bb-?3\b|hammond|organ|[óo]rgano|leslie|\bsub\b|sub ?bass|drone/i,
  /** «Sub» también es submezcla: los metales, cuerdas y voces nunca van a Graves («Horn Sub»). */
  NOT_LOW_WORDS: /horn|brass|metal|sax|bone|trp|tpt|trumpet|trompeta|string|cuerda|vox|voc|voz|choir|coro/i,
  /** Banda de los graves sostenidos, en VU (con 0 VU = −18 dBFS: de −25 a −20 dBFS). */
  LOW_BAND_VU: [-7, -2],

  /** Modo automático por el nombre: 'peak' | 'vu' | 'low'. */
  autoMode: (name) => {
    const n = String(name ?? '').replace(/[_.]+/g, ' '); // «HH_03», «BD IN_03»: el guion bajo no corta palabra
    return AddOnLogic.PEAK_WORDS.test(n) ? 'peak' : AddOnLogic.LOW_WORDS.test(n) && !AddOnLogic.NOT_LOW_WORDS.test(n) ? 'low' : 'vu';
  },
  /** Siguiente modo al hacer clic en la pastilla. */
  nextMode: (m) => ({ peak: 'vu', vu: 'low', low: 'peak' })[m] ?? 'peak',

  /** Objetivo VU en dBFS (0 VU = referencia) y techo de pico para no saturar al subir por VU. */
  vuRef: () => AddOnLogic._vuRef ?? AddOnLogic.config().common.vu_referencia_dBFS ?? -18,
  /** Calibración del VU elegida en la pantalla: −18 (por defecto) o −14 dBFS = 0 VU. */
  VU_REFS: [-18, -14],
  setVuRef(v) { AddOnLogic._vuRef = AddOnLogic.VU_REFS.includes(Number(v)) ? Number(v) : null; },
  peakCeiling: () => AddOnLogic.config().common.techo_pico_dBFS ?? -6,

  /** Colores por estado, para la pantalla. */
  stateColor(state) {
    return { inBand: 'green', lowClean: 'green', high: 'amber', lowNoisy: 'amber', excluded: 'none', noAudio: 'none', noTrim: 'none' }[state] ?? 'none';
  },

  isOutOfBand: (st) => st === 'high' || st === 'lowClean' || st === 'lowNoisy',

  /** Recuentos de la cabecera. rows: [{ result }]. */
  summary(rows, preset) {
    const target = AddOnLogic.targetPeak(preset);
    const c = AddOnLogic.config().common;
    return {
      changes: rows.filter((r) => r.result.proposal && r.result.proposal.delta !== 0).length,
      above: rows.filter((r) => r.result.state !== 'excluded' && r.result.peakNow > target + AddOnLogic.tolerance(preset)).length,
      excluded: rows.filter((r) => r.result.state === 'excluded').length,
    };
  },

  // ---------- Tarjetas (máster y bus en vivo) ----------
  /** Estado del bus de mezcla (pico en vivo, dBFS) según el preset. { color, key, params } */
  masterState(peakDb, preset) {
    if (!Number.isFinite(peakDb)) return { color: 'none', key: 'needPlay', params: {} };
    const h = -peakDb;
    if (preset.headroom_total_min_dB != null) {
      const p = { h, min: preset.headroom_total_min_dB, max: preset.headroom_total_max_dB };
      if (h < p.min) return { color: 'red', key: 'mHeadroomLow', params: p };
      if (h > p.max) return { color: 'amber', key: 'mHeadroomHigh', params: p };
      return { color: 'green', key: 'mHeadroomOk', params: p };
    }
    if (preset.mezcla_pico_min_dBFS != null) {
      const p = { peak: peakDb, min: preset.mezcla_pico_min_dBFS, max: preset.mezcla_pico_max_dBFS };
      if (peakDb > p.max) return { color: 'red', key: 'mMixHot', params: p };
      if (peakDb < p.min) return { color: 'amber', key: 'mMixLow', params: p };
      return { color: 'green', key: 'mMixOk', params: p };
    }
    const color = AddOnLogic.light(peakDb);
    return { color, key: `light_${color}`, params: { h } };
  },

  /**
   * Rango de pico del bus de mezcla (dBFS) que pide el preset: { min, max }. Estándar lo da como
   * headroom (10–15 dB → -15 … -10 dBFS); Mezcla y máster como pico (-6 … -3); sin rango propio, todo
   * lo que esté por debajo del rojo del semáforo vale.
   */
  masterRange(preset) {
    if (preset.headroom_total_min_dB != null) return { min: -preset.headroom_total_max_dB, max: -preset.headroom_total_min_dB };
    if (preset.mezcla_pico_min_dBFS != null) return { min: preset.mezcla_pico_min_dBFS, max: preset.mezcla_pico_max_dBFS };
    const c = AddOnLogic.config().common;
    return { min: -Infinity, max: c.semaforo_rojo_dBFS, target: c.semaforo_ambar_dBFS };
  },

  /**
   * Propuesta de trim para el máster a partir del pico medido en su salida (en vivo, tras sus plug-ins).
   * Fuera del rango del preset propone llevarlo al centro del rango (más margen para pasajes más fuertes);
   * dentro, nada. { target, trim, delta, clamped } o null. El trim va antes de los plug-ins: con
   * compresores o saturación en el máster el pico cambia menos que el trim, así que hay que volver a medir.
   */
  masterProposal(peakDb, trimDb, preset) {
    if (!Number.isFinite(peakDb) || trimDb === undefined) return null;
    const r = AddOnLogic.masterRange(preset);
    if (peakDb >= r.min && peakDb <= r.max) return null;
    const target = r.target ?? (r.min + r.max) / 2;
    const want = Math.round((trimDb + target - peakDb) * 10) / 10;
    const trim = AddOnLogic.clampTrim(want);
    const delta = Math.round((trim - trimDb) * 10) / 10;
    return delta === 0 ? null : { target, trim, delta, clamped: trim !== want };
  },

  /** Estado de un bus (pico en vivo) según el preset. */
  busState(peakDb, preset) {
    if (!Number.isFinite(peakDb)) return { color: 'none', key: 'needPlay', params: {} };
    if (preset.bus_headroom_dB != null) {
      const p = { m: -peakDb, hr: preset.bus_headroom_dB };
      return p.m >= p.hr ? { color: 'green', key: 'bMarginOk', params: p } : { color: 'red', key: 'bMarginLow', params: p };
    }
    const color = AddOnLogic.light(peakDb);
    return { color, key: `light_${color}`, params: {} };
  },

  // ---------- Avisos ----------
  /**
   * Avisos para el panel: [{ color: 'red'|'amber'|'info', key, params }].
   * rows: [{ name, fader, result }]; live: { masterPeak, busName, busPeak }.
   */
  warnings(rows, live, preset, { maxAbove = 4 } = {}) {
    const out = [];
    const target = AddOnLogic.targetPeak(preset);
    const tol = AddOnLogic.tolerance(preset);
    for (const r of rows) if (r.result.state === 'lowNoisy') out.push({ color: 'amber', key: 'wNoisy', params: { track: r.name, snr: r.result.snr } });
    const above = rows.filter((r) => r.result.state !== 'excluded' && r.result.peakNow > target + tol)
      .sort((a, b) => b.result.peakNow - a.result.peakNow);
    for (const r of above.slice(0, maxAbove)) out.push({ color: 'red', key: 'wAbove', params: { track: r.name, peak: r.result.peakNow, ref: target } });
    if (above.length > maxAbove) out.push({ color: 'red', key: 'wAboveMore', params: { n: above.length - maxAbove } });
    for (const r of rows) if (r.result.clamped) out.push({ color: 'amber', key: 'wClamped', params: { track: r.name } });
    const m = AddOnLogic.masterState(live.masterPeak, preset);
    if (m.color === 'red' || m.color === 'amber') out.push({ color: m.color, key: `w_${m.key}`, params: m.params });
    if (preset.bus_headroom_dB != null && live.busName) {
      const b = AddOnLogic.busState(live.busPeak, preset);
      if (b.color === 'red') out.push({ color: 'red', key: 'wBusLow', params: { bus: live.busName, ...b.params } });
    }
    if (preset.faders_referencia === 'unidad') {
      const far = rows.filter((r) => r.result.state !== 'excluded' && typeof r.fader === 'number' && Math.abs(r.fader) > 3);
      if (far.length) out.push({ color: 'amber', key: 'wFaders', params: { n: far.length } });
    }
    if (preset.master_limitador_reduccion_dB != null) out.push({ color: 'info', key: 'iLimiter', params: { gr: preset.master_limitador_reduccion_dB } });
    return out;
  },

  // ---------- Acciones ----------
  /**
   * Pone el trim de cada pista del plan [{ track, trim }] en UN solo paso de deshacer.
   * Se salta las pistas que ya están a ese valor (±0,05 dB) o no tienen trim. Devuelve cuántas cambió.
   */
  async applyTrims(session, plan, undoName) {
    const todo = plan.filter((p) => AddOnLogic.trimControls(p.track).length && Math.abs(p.trim - (AddOnLogic.trimDb(p.track) ?? 0)) >= 0.05);
    if (!todo.length) return 0;
    await session.transaction(undoName, async () => {
      for (const { track, trim } of todo) for (const c of AddOnLogic.trimControls(track)) await c.real.set(AddOnLogic.clampTrim(trim));
    });
    return todo.length;
  },

  /** Trim a 0 dB en las pistas dadas, en un solo paso de deshacer. */
  trimToZero(session, tracks, undoName) {
    return AddOnLogic.applyTrims(session, tracks.map((track) => ({ track, trim: 0 })), undoName);
  },
};

globalThis.AddOnLogic = AddOnLogic;
