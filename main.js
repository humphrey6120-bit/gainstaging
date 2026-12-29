// Gain Staging: pantalla. Analiza el audio de cada pista (sin reproducir), propone el trim según el
// preset, y lo aplica por fila o en toda la sesión (siempre un paso de deshacer). Los medidores en
// vivo (máster, bus, pista seleccionada) se leen con la escala calibrada de logic.js.

const $ = (id) => document.getElementById(id);
const L = AddOnLogic;
const ID = 'com.juanbru.gainstaging';
// Hasta la 0.3.1 el id era el de ejemplo de la plantilla: se copian una vez las preferencias guardadas
// (preset, valores personalizados, entrada, bus, exclusiones, idioma) al id nuevo.
(function migrateStorage(oldId = 'com.example.gainstaging') {
  try {
    if (localStorage.getItem(`${ID}.migrated`)) return;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(`${oldId}.`)) continue;
      const nk = ID + k.slice(oldId.length);
      if (localStorage.getItem(nk) === null) localStorage.setItem(nk, localStorage.getItem(k));
    }
    localStorage.setItem(`${ID}.migrated`, '1');
  } catch {}
})();
const t = (k, p) => I18N.t(k, fmtParams(p));
const store = {
  get(n, fb) { try { return localStorage.getItem(`${ID}.${n}`) ?? fb; } catch { return fb; } },
  set(n, v) {
    try { localStorage.setItem(`${ID}.${n}`, String(v)); } catch {}
    if (SYNCED(n)) { prefsDirty.add(n); savePrefs(); }
  },
};

// Preferencias también en LUNA (luna.storage, SDK 3.1.3): localStorage puede vaciarse al actualizar el
// add-on. localStorage sigue siendo la copia rápida que se lee al abrir; LUNA guarda un registro `prefs`
// con las claves globales (SYNCED). Al conectar, si LUNA tiene valores que aquí faltan o difieren (tras una
// actualización), se copian y se recarga la página una vez para aplicarlos; las que solo había aquí se suben.
const SYNCED = (name) => ['preset', 'custom', 'filter', 'input', 'lang', 'tourSeen'].includes(name);
let lunaPrefs = null;
let prefsTimer = 0;
const prefsDirty = new Set(); // cambiadas en esta página antes de conectar: no las pisa LUNA
function localPrefs() {
  const out = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(`${ID}.`) && SYNCED(k.slice(ID.length + 1))) out[k.slice(ID.length + 1)] = localStorage.getItem(k);
    }
  } catch {}
  return out;
}
function flushPrefs() {
  clearTimeout(prefsTimer);
  prefsTimer = 0;
  if (lunaPrefs) lunaPrefs.set('prefs', localPrefs()).catch(() => {});
}
function savePrefs() {
  if (!lunaPrefs) return;
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(flushPrefs, 300);
}
/** Lee las preferencias guardadas en LUNA. Devuelve true si va a recargar la página para aplicarlas. */
async function syncPrefs() {
  let changed = false;
  try {
    const ctx = luna.storage.context(ID);
    const saved = await ctx.get('prefs');
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) {
        if (!SYNCED(k) || typeof v !== 'string' || prefsDirty.has(k)) continue;
        try { if (localStorage.getItem(`${ID}.${k}`) !== v) { localStorage.setItem(`${ID}.${k}`, v); changed = true; } } catch {}
      }
    }
    lunaPrefs = ctx;
    await ctx.set('prefs', localPrefs());
  } catch { lunaPrefs = null; return false; } // sin luna.storage: se queda con localStorage
  // Una sola recarga seguida: la marca solo queda puesta entre la recarga y la conexión siguiente.
  let reloaded = false;
  try { reloaded = sessionStorage.getItem(`${ID}.prefsReloaded`) === '1'; sessionStorage.removeItem(`${ID}.prefsReloaded`); } catch {}
  if (!changed || reloaded) return false;
  try { sessionStorage.setItem(`${ID}.prefsReloaded`, '1'); } catch {}
  location.reload();
  return true;
}

/** Números de los textos: enteros tal cual, el resto con un decimal y la coma del idioma. */
function fmtParams(p = {}) {
  const out = {};
  for (const [k, v] of Object.entries(p)) out[k] = typeof v === 'number' ? (Number.isInteger(v) ? String(v) : I18N.num(v, 1)) : v;
  return out;
}
const db1 = (x) => I18N.num(x, 1);

let luna;
let session;
let rows = []; // { track, name, bus, analysis, excluded }
// Valores del preset Personalizado guardados en este equipo (se limpian al leerlos).
try { L.setCustomValues(JSON.parse(store.get('custom', 'null'))); } catch { L.setCustomValues(null); }
let presetId = store.get('preset', L.defaultPresetId());
L.setVuRef(store.get('vuRef', null));
let busy = false;
let statusFn = () => t('connecting');
let releases = [];   // escuchas de la sesión
let rowReleases = []; // escuchas de trims y faders de las filas
let meterReleases = { master: [], bus: [], track: [] };
// Medidores en vivo: un valor por canal (L, R) en la escala 0..1 de LUNA; holds = pico máximo por
// canal desde que empezó la reproducción.
const live = {
  master: { levels: [], holds: [], meter: null },
  bus: { levels: [], holds: [], meter: null },
  track: { levels: [], holds: [], meter: null, id: null, channel: null },
  input: { db: -Infinity, hold: -Infinity, release: null },
};

const setStatus = (fn) => { statusFn = fn; $('status').textContent = fn(); };
const unsub = (list) => { for (const u of list.splice(0)) { try { u(); } catch {} } };
const preset = () => L.preset(presetId);

// ---------- Exclusiones (por sesión, en este equipo) ----------
const exclKey = () => `excl.${session?.uid ?? session?.id}`;
const loadExcluded = () => { try { return new Set(JSON.parse(store.get(exclKey(), '[]'))); } catch { return new Set(); } };
const saveExcluded = () => store.set(exclKey(), JSON.stringify(rows.filter((r) => r.excluded).map((r) => r.track.id)));
// Modo Pico/VU elegido a mano (por sesión, en este equipo); sin elegir, el automático por el nombre.
const modeKey = () => `mode.${session?.uid ?? session?.id}`;
const loadModes = () => { try { return JSON.parse(store.get(modeKey(), '{}')); } catch { return {}; } };
const saveModes = () => store.set(modeKey(), JSON.stringify(Object.fromEntries(rows.filter((r) => r.modeSet).map((r) => [r.track.id, r.mode]))));

// ---------- Análisis ----------
async function analyzeAll() {
  if (!session || busy) return;
  busy = true;
  $('remeasure').disabled = true;
  const t0 = performance.now();
  try {
    await session.tracks.load();
    await session.playlists.load();
    await session.sources?.load();
    await session.buses?.load?.();
    const tracks = session.visibleTracks.filter((tk) => (tk.trackType.value ?? 'audio') === 'audio');
    await Promise.all(tracks.map((tk) => Promise.all([tk.loadStrip(), tk.controls.load()])));
    const tree = Luna.folderTree(session); // carpetas de suma, para el bus de cada pista
    const excluded = loadExcluded();
    const modes = loadModes();
    const next = [];
    let i = 0;
    for (const tk of tracks) {
      i++;
      setStatus(() => t('analyzing', { n: i, total: tracks.length }));
      const analysis = await L.analyzeTrack(session, tk).catch(() => ({ clips: 0, peakDb: -Infinity, rmsDb: -Infinity, noiseDb: -Infinity }));
      const nm = tk.name.value ?? tk.id;
      next.push({ track: tk, name: nm, bus: L.busName(tk, tree), analysis, excluded: excluded.has(tk.id), mode: modes[tk.id] ?? L.autoMode(nm), modeSet: tk.id in modes });
    }
    rows = next;
    unsub(rowReleases);
    for (const r of rows) {
      // Al cambiar un trim, los picos retenidos ya no valen: se vuelven a medir desde ese momento.
      for (const c of L.trimControls(r.track)) rowReleases.push(c.real.onChange(() => { resetHolds(); render(); schedulePaint(); }));
      rowReleases.push(r.track.gain.real.onChange(render));
      rowReleases.push(r.track.name.onChange(() => { r.name = r.track.name.value ?? r.name; render(); }));
      // El bus cambia si cambia la salida o la pista entra o sale de una carpeta.
      const rebus = () => { r.bus = L.busName(r.track, Luna.folderTree(session)); render(); };
      if (r.track.main?.destination) rowReleases.push(r.track.main.destination.onChange(rebus));
      if (r.track.folderUid) rowReleases.push(r.track.folderUid.onChange(rebus));
    }
    const s = (performance.now() - t0) / 1000;
    setStatus(() => t('analyzed', { n: rows.length, s: Math.round(s * 10) / 10 }));
  } catch (e) {
    setStatus(() => t('errorMsg', { msg: e.message }));
  } finally {
    busy = false;
    $('remeasure').disabled = false;
    bindTrackMeter(); // la tabla ya tiene las pistas: conectar el medidor de la seleccionada
    render();
  }
}

// ---------- Cálculo ----------
let kbPlan = null; // preset «Bombo y bajo»: plan de grupo (batería con un mismo cambio, bajo con el bombo)
function computed() {
  const p = preset();
  kbPlan = p.kick_vu != null ? L.kickBassPlan(rows.map((r) => ({ id: r.track.id, name: r.name, analysis: r.analysis, trimDb: L.trimDb(r.track), excluded: r.excluded })), p) : null;
  return rows.map((r) => ({
    ...r,
    fader: r.track.gain.real.value,
    trim: L.trimDb(r.track),
    kbRole: kbPlan?.roles.get(r.track.id) ?? null,
    result: L.classify({ analysis: r.analysis, trimDb: L.trimDb(r.track), excluded: r.excluded, mode: r.mode, want: kbPlan?.want.get(r.track.id), wantLimited: kbPlan?.limited.has(r.track.id) }, p),
  }));
}

/** Ids de las pistas seleccionadas en LUNA; si no hay selección, la pista enfocada. */
function selectedIds() {
  const sel = session?.context?.selectionTracks?.value;
  if (Array.isArray(sel) && sel.length) return sel;
  const f = session?.focusedTrack?.value;
  return f ? [f.id] : [];
}

function proposalText(res, role = null) {
  if (res.state === 'lowNoisy') return { cls: 'warn', text: t('propCheck') };
  if (!res.proposal || res.proposal.delta === 0) return { cls: 'none', text: t('propNone') };
  const d = Math.abs(res.proposal.delta);
  const grp = role === 'kick' || role === 'drum' ? ` · ${t('propDrumGroup')}` : role === 'bass' ? ` · ${t('propWithKick')}` : '';
  return { cls: '', text: t(res.proposal.delta < 0 ? 'propDown' : 'propUp', { d }) + grp + (res.limited ? ` · ${t('propLimited')}` : '') };
}

/**
 * Fila fija del máster: pico medido en su salida mientras suena (tras sus plug-ins) y propuesta de trim
 * según el rango del preset. No entra en "Aplicar todo": se ajusta después de las pistas, con la mezcla sonando.
 */
function masterRow() {
  const m = session?.master;
  if (!m || !L.trimControls(m).length) return null;
  const p = preset();
  const peak = holdDb('master');
  const trim = L.trimDb(m);
  const state = L.masterState(peak, p);
  const proposal = L.masterProposal(peak, trim, p);
  const tr = document.createElement('tr');
  tr.className = 'master';
  tr.title = t('masterRowTip');
  tr.innerHTML = `<td class="chk"></td><td class="name"></td><td class="bus">—</td><td class="mode"></td>
    <td class="num pk"></td><td class="num vu">—</td><td class="num rms">—</td><td class="num noise">—</td>
    <td class="st"><span class="dot c-${state.color}"></span></td><td class="prop"></td><td class="act"><button></button></td>`;
  tr.querySelector('.name').textContent = `${t('master')} · ${m.name.value ?? ''}`;
  tr.querySelector('.pk').textContent = db1(peak);
  tr.querySelector('.dot').textContent = t(state.key, state.params);
  const pr = proposal ? { cls: '', text: t(proposal.delta < 0 ? 'propDown' : 'propUp', { d: Math.abs(proposal.delta) }) }
    : Number.isFinite(peak) ? { cls: 'none', text: t('propNone') } : { cls: 'none', text: '—' }; // "Reproduce para medir" ya está en Estado
  const pc = tr.querySelector('.prop');
  pc.className = `prop ${pr.cls}`;
  pc.textContent = pr.text;
  const btn = tr.querySelector('.act button');
  btn.textContent = t('apply');
  btn.disabled = !proposal;
  btn.onclick = async (e) => {
    e.stopPropagation();
    try {
      const n = await L.applyTrims(session, [{ track: m, trim: proposal.trim }], t('undoOne', { track: t('master') }));
      setStatus(() => (n ? t('applied', { n }) : t('nothing')));
    } catch (err) {
      setStatus(() => t('errorMsg', { msg: err.message }));
    }
    render();
  };
  return { tr, proposal, state };
}

// ---------- Pintar ----------
function render() {
  if (!session) return;
  const p = preset();
  const data = computed();
  const sum = L.summary(data, p);
  const warns = L.warnings(data, { masterPeak: holdDb('master'), busName: busLabel(), busPeak: holdDb('bus') }, p);
  const warnTracks = new Set(warns.map((w) => w.params?.track).filter(Boolean));

  $('subtitle').textContent = `${session.name.value ?? ''} · ${t('tracksCount', { n: rows.length })}`;
  $('sumChanges').innerHTML = boldNum(t('changes', { n: sum.changes }));
  $('sumWarn').innerHTML = boldNum(t('warningsCount', { n: warns.filter((w) => w.color !== 'info').length }));
  $('sumAbove').innerHTML = boldNum(t('aboveCount', { n: sum.above }));
  $('sumExcl').innerHTML = boldNum(t('excludedCount', { n: sum.excluded }));

  // Tabla
  const filter = $('filter').value;
  const shown = data.filter((r) => filter === 'all'
    || (filter === 'out' && L.isOutOfBand(r.result.state))
    || (filter === 'warn' && (warnTracks.has(r.name) || r.result.state === 'lowNoisy'))
    || (filter === 'excl' && r.result.state === 'excluded'));
  $('showing').textContent = t('showing', { shown: shown.length, total: data.length });
  const sel = new Set(selectedIds());
  const tb = $('rows');
  tb.innerHTML = '';
  // La fila del máster va en la cabecera de la tabla, que queda fija al desplazar las pistas.
  document.querySelector('thead tr.master')?.remove();
  const mr = masterRow();
  if (mr && (filter === 'all' || (filter === 'out' && mr.proposal) || (filter === 'warn' && mr.state.color !== 'green' && mr.state.color !== 'none'))) document.querySelector('thead').appendChild(mr.tr);
  for (const r of shown) {
    const res = r.result;
    const tr = document.createElement('tr');
    tr.className = `${res.state === 'excluded' ? 'excl' : ''} ${sel.has(r.track.id) ? 'sel' : ''}`;
    const pr = proposalText(res, r.kbRole);
    const color = L.stateColor(res.state);
    tr.innerHTML = `<td class="chk"><input type="checkbox"></td><td class="name"></td><td class="bus"></td>
      <td class="mode"><button class="modeBtn"></button></td><td class="num pk"></td><td class="num vu"></td><td class="num rms"></td><td class="num noise"></td>
      <td class="st"><span class="dot c-${color}"></span></td><td class="prop ${pr.cls}"></td><td class="act"><button></button></td>`;
    const chk = tr.querySelector('input');
    chk.checked = !r.excluded;
    chk.title = t('excludeTip');
    chk.onclick = (e) => { e.stopPropagation(); const row = rows.find((x) => x.track === r.track); row.excluded = !chk.checked; saveExcluded(); render(); };
    tr.querySelector('.name').textContent = r.name;
    tr.querySelector('.name').title = r.name; // nombre completo si no cabe
    tr.querySelector('.bus').textContent = r.bus || t('masterBus');
    tr.querySelector('.bus').title = r.bus || t('masterBus');
    tr.querySelector('.pk').textContent = db1(res.peakNow);
    tr.querySelector('.pk').className = `num pk ${res.state !== 'excluded' && res.light !== 'green' ? `c-${res.light}` : ''}`;
    const mb = tr.querySelector('.modeBtn');
    mb.textContent = t({ vu: 'modeVu', low: 'modeLow' }[res.mode] ?? 'modePeak');
    mb.className = `modeBtn ${res.mode}${r.modeSet ? ' set' : ''}`;
    mb.title = t('modeTip');
    mb.onclick = (e) => { e.stopPropagation(); const row = rows.find((x) => x.track === r.track); row.mode = L.nextMode(row.mode); row.modeSet = row.mode !== L.autoMode(row.name); saveModes(); render(); };
    tr.querySelector('td.pk').classList.toggle('on', res.mode === 'peak');
    tr.querySelector('td.vu').textContent = Number.isFinite(res.vuNow) ? `${res.vuNow > 0 ? '+' : ''}${db1(res.vuNow)}` : '—';
    tr.querySelector('td.vu').className = `num vu ${res.mode !== 'peak' ? 'on' : ''}`;
    tr.querySelector('.rms').textContent = db1(res.rmsNow);
    tr.querySelector('.noise').textContent = db1(res.noiseNow);
    tr.querySelector('.dot').textContent = t(`st_${res.state}`);
    tr.querySelector('.prop').textContent = pr.text;
    const btn = tr.querySelector('.act button');
    btn.textContent = t('apply');
    btn.disabled = !res.proposal || res.proposal.delta === 0;
    btn.onclick = (e) => { e.stopPropagation(); applyRows([r], t('undoOne', { track: r.name })); };
    tr.onclick = () => selectTrack(r.track);
    tb.appendChild(tr);
  }
  $('empty').hidden = shown.length > 0;
  $('empty').textContent = rows.length ? '—' : busy ? '' : t('st_noAudio');

  // Tarjeta: pista más alta
  const loud = data.filter((r) => r.result.state !== 'excluded' && Number.isFinite(r.result.peakNow))
    .sort((a, b) => b.result.peakNow - a.result.peakNow)[0];
  if (loud) {
    const st = loud.result.state === 'high' ? 'reduce' : loud.result.state === 'lowClean' ? 'raise' : 'ok';
    const c = loud.result.state === 'high' ? 'amber' : L.stateColor(loud.result.state);
    setCard('cardLoudest', loud.result.peakNow, c, t('loudestState', { track: loud.name, state: t(st) }));
  } else setCard('cardLoudest', -Infinity, 'none', '—');

  // Barra lateral
  renderPresets();
  const dl = $('objectives');
  dl.innerHTML = '';
  // Con Personalizado, sus valores ya están en el formulario: aquí solo lo demás.
  const inForm = new Set(['objRef', 'objTol', 'objBusHr', 'objHeadroom']);
  for (const o of L.objectives(p, (x, d) => I18N.num(x, d)).filter((o) => !(p.custom && inForm.has(o.key)))) {
    const dt = document.createElement('dt'); dt.textContent = t(o.key);
    const dd = document.createElement('dd'); dd.textContent = o.value.startsWith('val') ? t(o.value) : o.value;
    dl.append(dt, dd);
  }
  const wl = $('warns');
  wl.innerHTML = '';
  if (!warns.length) wl.innerHTML = `<div class="none">${t('noWarnings')}</div>`;
  for (const w of warns) {
    const d = document.createElement('div');
    d.className = w.color;
    d.textContent = t(w.key, w.params);
    wl.appendChild(d);
  }

  // Botones
  const changes = data.filter((r) => r.result.proposal && r.result.proposal.delta !== 0);
  $('applyAll').textContent = t('applyAll', { n: changes.length });
  $('applyAll').disabled = !changes.length;
  $('undo').disabled = session.canUndo?.value === false;
  const zero = zeroTargets();
  const selRows = rows.filter((r) => sel.has(r.track.id));
  $('trimZero').textContent = selRows.length > 1 ? t('trimZeroN', { n: selRows.length }) : selRows.length === 1 ? t('trimZero', { track: selRows[0].name }) : t('trimZeroNone');
  $('trimZero').disabled = !zero.length;

  paintCards();
  paintMeters();
}

const boldNum = (s) => s.replace(/^(\S+)/, '<b>$1</b>');

function setCard(id, db, color, text) {
  const el = $(id);
  el.dataset.c = color;
  el.querySelector('.v').textContent = db1(db);
  const st = el.querySelector('.state');
  st.className = `state dot c-${color}`;
  st.textContent = text;
}

function renderPresets() {
  const box = $('presets');
  box.innerHTML = '';
  for (const p of L.presets()) {
    const b = document.createElement('button');
    b.textContent = t(p.nameKey);
    b.className = p.id === presetId ? 'on' : '';
    b.onclick = () => { presetId = p.id; store.set('preset', p.id); render(); };
    box.appendChild(b);
  }
  renderCustomForm();
  // Calibración del VU (0 VU = −18 o −14 dBFS) y, con «Bombo y bajo», qué da lo propuesto.
  const cal = $('vuCal');
  cal.innerHTML = L.VU_REFS.map((v) => `<option value="${v}">${t('vuCalOpt', { v: I18N.num(v, 0) })}</option>`).join('');
  cal.value = String(L.vuRef());
  const info = $('kbInfo');
  info.hidden = preset().kick_vu == null;
  if (!info.hidden) info.textContent = !kbPlan ? t('kbNoKick') : kbPlan.togetherVu == null ? t('kbKickOnly', { k: I18N.num(kbPlan.kickVu, 1) }) : t('kbInfo', { k: I18N.num(kbPlan.kickVu, 1), kb: I18N.num(kbPlan.togetherVu, 1) });
}

// ---------- Preset Personalizado ----------
const CUSTOM_FIELDS = [
  ['pista_pico_objetivo_dBFS', 'cTarget'],
  ['tolerancia_dB', 'cTol'],
  ['headroom_total_min_dB', 'cHrMin'],
  ['headroom_total_max_dB', 'cHrMax'],
  ['bus_headroom_dB', 'cBusHr'],
];

/** Formulario de Personalizado: visible solo con ese preset. Se construye una vez y luego solo se actualiza. */
function renderCustomForm() {
  const form = $('customForm');
  form.hidden = presetId !== 'custom';
  if (form.hidden) return;
  const { limits } = L.config().custom;
  if (!form.childElementCount) {
    for (const [k] of CUSTOM_FIELDS) {
      const lab = document.createElement('label');
      lab.htmlFor = `c_${k}`;
      lab.dataset.k = k;
      const inp = document.createElement('input');
      inp.id = `c_${k}`;
      inp.type = 'number';
      inp.step = '0.5';
      [inp.min, inp.max] = limits[k].map(String);
      inp.onchange = () => saveCustom({ ...L.customValues(), [k]: inp.value });
      form.append(lab, inp);
    }
    const help = document.createElement('p');
    help.className = 'help';
    const reset = document.createElement('button');
    reset.onclick = () => saveCustom(null);
    form.append(help, reset);
  }
  const v = L.customValues();
  for (const [k, key] of CUSTOM_FIELDS) {
    form.querySelector(`label[data-k="${k}"]`).textContent = t(key);
    const inp = $(`c_${k}`);
    inp.title = t('cRange', { min: limits[k][0], max: limits[k][1] });
    if (document.activeElement !== inp) inp.value = String(v[k]);
  }
  form.querySelector('.help').textContent = t('cHelp');
  form.querySelector('button').textContent = t('cReset');
}

function saveCustom(values) {
  const v = L.setCustomValues(values);
  store.set('custom', JSON.stringify(v));
  // Lo que se corrigió (fuera de límites, máx ≤ mín) se ve en los campos al momento.
  for (const [k] of CUSTOM_FIELDS) $(`c_${k}`).value = String(v[k]);
  render();
}

// ---------- Acciones ----------
async function applyRows(list, undoName) {
  const plan = list.filter((r) => r.result.proposal && r.result.proposal.delta !== 0).map((r) => ({ track: r.track, trim: r.result.proposal.trim }));
  try {
    const n = await L.applyTrims(session, plan, undoName);
    setStatus(() => (n ? t('applied', { n }) : t('nothing')));
  } catch (e) {
    setStatus(() => t('errorMsg', { msg: e.message }));
  }
  render();
}

function confirmApplyAll() {
  const list = computed().filter((r) => r.result.proposal && r.result.proposal.delta !== 0);
  if (!list.length) return;
  $('confirmBody').textContent = t('confirmBody', { n: list.length });
  $('confirmOk').textContent = t('confirmOk', { n: list.length });
  const ul = $('confirmList');
  ul.innerHTML = '';
  for (const r of list) {
    const li = document.createElement('li');
    const a = document.createElement('span'); a.textContent = r.name;
    const b = document.createElement('span'); b.textContent = `${db1(r.trim ?? 0)} → ${db1(r.result.proposal.trim)} dB`;
    li.append(a, b);
    ul.appendChild(li);
  }
  const dlg = $('confirm');
  $('confirmCancel').onclick = () => dlg.close();
  $('confirmOk').onclick = () => { dlg.close(); applyRows(list, t('undoAll', { n: list.length })); };
  dlg.showModal();
}

/** Pistas seleccionadas cuyo trim no está ya en 0. */
function zeroTargets() {
  const sel = new Set(selectedIds());
  return rows.filter((r) => sel.has(r.track.id) && L.trimControls(r.track).length && Math.abs(L.trimDb(r.track) ?? 0) >= 0.05).map((r) => r.track);
}

async function trimZero() {
  try {
    const n = await L.trimToZero(session, zeroTargets(), t('undoZero'));
    setStatus(() => (n ? t('applied', { n }) : t('nothing')));
  } catch (e) {
    setStatus(() => t('errorMsg', { msg: e.message }));
  }
  render();
}

/** Clic en una fila: la selecciona también en LUNA. */
async function selectTrack(track) {
  try {
    await session.context.selectionTracks.set([track.id]);
    await session.context.lastSelectedTrack.set(track.id);
  } catch {}
  bindTrackMeter();
  render();
}

// ---------- Medidores en vivo ----------
const maxOf = (a) => a.reduce((m, v) => Math.max(m, v ?? 0), 0);
const holdDb = (k) => (maxOf(live[k].holds) > 0 ? L.meterToDb(maxOf(live[k].holds)) : -Infinity);
const playing = () => session?.transport?.playing?.value === true;
const resetHolds = () => { for (const k of ['master', 'bus', 'track']) live[k].holds = []; live.input.hold = -Infinity; };

function watchMeter(kind, meter, channel) {
  unsub(meterReleases[kind]);
  live[kind].levels = [];
  live[kind].holds = [];
  live[kind].meter = meter ?? null;
  live[kind].chans = channel ? L.meterChannels(channel) : null;
  if (!meter) return;
  meterReleases[kind].push(meter.onChange(() => {
    const lv = meter.level.value ?? [];
    live[kind].levels = lv;
    if (playing()) lv.forEach((v, i) => { if (v > (live[kind].holds[i] ?? 0)) live[kind].holds[i] = v; });
    schedulePaint();
  }));
}

let painting = false;
function schedulePaint() {
  if (painting) return;
  painting = true;
  requestAnimationFrame(() => { painting = false; paintCards(); paintMeters(); });
}

function busLabel() {
  const b = session?.buses?.items?.find((x) => x.id === $('busSel').value);
  return b?.name?.value ?? '';
}

/** Refresca solo la fila del máster (su pico cambia mientras suena), como mucho 4 veces por segundo. */
let masterRowAt = 0;
function refreshMasterRow() {
  const old = document.querySelector('thead tr.master');
  if (!old || performance.now() - masterRowAt < 250) return;
  masterRowAt = performance.now();
  const mr = masterRow();
  if (mr) old.replaceWith(mr.tr);
}

function paintCards() {
  if (!session) return;
  refreshMasterRow();
  const p = preset();
  const m = L.masterState(holdDb('master'), p);
  setCard('cardMaster', holdDb('master'), m.color, t(m.key, m.params));
  if ($('busSel').value) {
    const b = L.busState(holdDb('bus'), p);
    setCard('cardBus', holdDb('bus'), b.color, t(b.key, b.params));
  } else setCard('cardBus', -Infinity, 'none', t('noBus'));
  const inp = live.input;
  if (inp.release) {
    const c = Number.isFinite(inp.hold) ? L.light(inp.hold) : 'none';
    setCard('cardInput', inp.hold, c, Number.isFinite(inp.hold) ? t(`light_${c}`) : t('needPlay'));
  } else setCard('cardInput', -Infinity, 'none', t('inputNone'));
}

/**
 * Pinta un medidor de uno o dos canales. zones = { green, amber } en dBFS: hasta `green` verde,
 * hasta `amber` amarillo, después rojo. afterDb: pico previsto tras aplicar (línea discontinua).
 */
function paintMeterEl(el, k, zones, afterDb = -Infinity) {
  const { levels, holds, meter, chans } = live[k];
  // Mono: una barra; estéreo (pista o bus): dos. Del formato del canal, si no de lo que envía LUNA.
  const n = chans ?? Math.max(1, Math.min(2, levels.length || meter?.streams || 1));
  const g = `${(L.dbToMeter(zones.green) * 100).toFixed(1)}%`;
  const a = `${(L.dbToMeter(zones.amber) * 100).toFixed(1)}%`;
  const after = Number.isFinite(afterDb) ? Math.min(1, L.dbToMeter(afterDb)) : 0;
  el.querySelectorAll('.bar').forEach((bar, i) => {
    bar.hidden = i >= n;
    if (i >= n) return;
    bar.style.setProperty('--g', g);
    bar.style.setProperty('--a', a);
    const w = bar.clientWidth;
    bar.querySelector('i').style.transform = `translateX(${Math.min(1, levels[i] ?? 0) * 100}%)`;
    const h = Math.min(1, holds[i] ?? 0);
    bar.querySelector('b').style.transform = `translateX(${h * w - 1}px)`;
    bar.querySelector('b').style.display = h > 0 ? 'block' : 'none';
    const u = bar.querySelector('u');
    u.style.display = after > 0 ? 'block' : 'none';
    if (after > 0) u.style.transform = `translateX(${after * w - 1}px)`;
  });
}

function paintMeters() {
  if (!session) return;
  const c = L.config().common;
  // Máster: franjas fijas, como LUNA (verde < -6, amarillo -6…-3, rojo desde -3).
  const mm = $('mMaster');
  mm.querySelector('.txt').textContent = t('peakShort', { p: db1(holdDb('master')) });
  paintMeterEl(mm, 'master', { green: c.semaforo_ambar_dBFS, amber: c.semaforo_rojo_dBFS });

  // Pista: verde hasta el objetivo del preset + tolerancia, amarillo "alta", rojo desde -3.
  const mt = $('mTrack');
  const r = computed().find((x) => x.track.id === live.track.id);
  const zones = { green: Math.min(c.semaforo_rojo_dBFS, L.targetPeak(preset()) + L.tolerance(preset())), amber: c.semaforo_rojo_dBFS };
  if (!r && live.track.channel) {
    // Un bus o una pista sin análisis (MIDI, instrumento…): solo el medidor, sin propuesta.
    mt.querySelector('.name').textContent = live.track.channel.name?.value ?? live.track.channel.id;
    mt.querySelector('.txt').textContent = t('peakShort', { p: db1(holdDb('track')) });
    paintMeterEl(mt, 'track', zones);
    return;
  }
  if (!r) {
    mt.querySelector('.name').textContent = t('noTrackSel');
    mt.querySelector('.txt').textContent = '';
    paintMeterEl(mt, 'track', zones);
    return;
  }
  const prop = r.result.proposal;
  mt.querySelector('.name').textContent = prop && prop.delta !== 0 ? t('trackMeter', { track: r.name, t: db1(prop.trim) }) : r.name;
  mt.querySelector('.txt').textContent = t('peakShort', { p: db1(holdDb('track')) });
  const afterDb = prop && prop.delta !== 0 ? holdDb('track') + prop.delta : -Infinity;
  paintMeterEl(mt, 'track', zones, afterDb);
}

/** Conecta el medidor de la pista seleccionada. Si la tabla aún no tiene esa pista, lo reintenta luego. */
function bindTrackMeter() {
  const id = selectedIds()[0] ?? null;
  // La pista o el bus seleccionado en LUNA (buses incluidos, menos el máster, que ya tiene el suyo).
  const tk = rows.find((r) => r.track.id === id)?.track
    ?? session?.tracks?.byId?.(id)
    ?? session?.buses?.items?.find((b) => b.id === id && !b.isMaster);
  if (id === live.track.id && live.track.meter && live.track.meter === tk?.meter) return;
  live.track.id = id;
  live.track.channel = tk ?? null;
  watchMeter('track', tk?.meter, tk);
  // Una pista o bus que la tabla no cargó: se carga su tira una vez y se vuelve a conectar.
  if (tk && !tk.meter && !tk.__gsStrip) {
    tk.__gsStrip = true;
    tk.loadStrip?.().then(() => { if (live.track.channel === tk && tk.meter) { live.track.meter = null; bindTrackMeter(); } }).catch(() => {});
  }
}

function bindBusMeter() {
  const bus = session?.buses?.items?.find((x) => x.id === $('busSel').value);
  watchMeter('bus', bus?.meter, bus);
  store.set(`bus.${session?.uid}`, $('busSel').value);
  render();
}

async function fillBuses() {
  await session.buses?.load?.();
  const buses = (session.buses?.items ?? []).filter((b) => !b.isMaster && (b.busType.value ?? 'aux') === 'aux');
  await Promise.all(buses.map((b) => b.loadStrip?.()));
  const sel = $('busSel');
  const saved = store.get(`bus.${session.uid}`, '');
  sel.innerHTML = '';
  for (const b of buses) {
    const o = document.createElement('option');
    o.value = b.id;
    o.textContent = b.name.value ?? b.id;
    sel.appendChild(o);
  }
  const guess = buses.find((b) => /bat|drum|bater/i.test(b.name.value ?? ''))?.id;
  sel.value = buses.some((b) => b.id === saved) ? saved : guess ?? buses[0]?.id ?? '';
  sel.disabled = !buses.length;
  bindBusMeter();
}

// ---------- Entrada de la interfaz (Apollo o cualquier otra que use LUNA) ----------
// signalLevelPeak de la entrada del dispositivo, con L.watchInputLevel (input.watchAnalysis): LUNA
// envía cada pico nuevo, sin sondeo. El análisis se deja como estaba al cambiar de entrada o cerrar.
async function fillInputs() {
  const sel = $('inputSel');
  let ins = [];
  try { ins = await L.listInputs(luna); } catch {}
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '—';
  sel.appendChild(none);
  // Con más de una interfaz, agrupadas por dispositivo.
  const devices = [...new Set(ins.map((i) => i.device))];
  for (const dev of devices) {
    const parent = devices.length > 1 ? document.createElement('optgroup') : sel;
    if (parent !== sel) { parent.label = dev; sel.appendChild(parent); }
    for (const i of ins.filter((x) => x.device === dev)) {
      const o = document.createElement('option');
      o.value = i.key;
      o.textContent = i.name;
      parent.appendChild(o);
    }
  }
  const saved = store.get('input', '');
  // Lo guardado puede ser la clave nueva (dispositivo/entrada) o solo el uid de antes.
  sel.value = ins.find((i) => i.key === saved || i.uid === saved)?.key ?? '';
  await bindInput();
}

function stopInput() {
  const inp = live.input;
  try { inp.release?.(); } catch {}
  inp.release = null;
  inp.db = -Infinity;
  inp.hold = -Infinity;
}

let inputSeq = 0;
async function bindInput() {
  stopInput();
  const seq = ++inputSeq;
  const uid = $('inputSel').value;
  store.set('input', uid);
  if (!uid) return paintCards();
  const w = await L.watchInputLevel(luna, uid, (db) => {
    live.input.db = db;
    if (!Number.isFinite(live.input.hold) || db > live.input.hold) live.input.hold = db;
    schedulePaint();
  }).catch(() => null);
  if (seq !== inputSeq) { w?.release(); return; } // se cambió de entrada mientras tanto
  live.input.release = w?.release ?? null;
  paintCards();
}

// ---------- Sesión ----------
async function bindSession() {
  unsub(releases);
  unsub(rowReleases);
  for (const k of Object.keys(meterReleases)) unsub(meterReleases[k]);
  live.track.id = null;
  rows = [];
  session = luna.sessions.current();
  if (!session) { setStatus(() => t('noSession')); $('rows').innerHTML = ''; return; }
  await session.ready();
  setStatus(() => '');
  await session.buses?.load?.();
  const master = session.master;
  await master?.loadStrip?.();
  watchMeter('master', master?.meter, master);
  // Trim del máster: sus controles, y al cambiarlo el pico retenido se vuelve a medir.
  await master?.controls?.load?.().catch(() => {});
  for (const c of master ? L.trimControls(master) : []) releases.push(c.real.onChange(() => { resetHolds(); render(); schedulePaint(); }));
  await fillBuses();
  // Al empezar a reproducir, los picos máximos vuelven a cero.
  releases.push(session.transport.playing.onChange(() => { if (playing()) { resetHolds(); schedulePaint(); } }));
  releases.push(session.canUndo.onChange(render));
  const onSel = () => { bindTrackMeter(); render(); };
  releases.push(session.focusedTrack.onChange(onSel));
  if (session.context?.selectionTracks) releases.push(session.context.selectionTracks.onChange(onSel));
  let pending;
  releases.push(session.tracks.onChange(() => { clearTimeout(pending); pending = setTimeout(analyzeAll, 600); }));
  releases.push(() => clearTimeout(pending));
  await analyzeAll();
  bindTrackMeter();
  render();
}

// ---------- Tutorial «?» (tour.js) ----------
let tour;
function initTour() {
  tour = Tour.create({
    t, storageKey: `${ID}.tourSeen`, accent: '#4fb8a4',
    onEnd: () => { prefsDirty.add('tourSeen'); savePrefs(); }, // visto también en LUNA: tras actualizar no vuelve a salir
    steps: [{ sel: ['.cards'] }, { sel: ['.summary'] }, { sel: ['.table'] }, { sel: ['#mMaster'], up: 'section' }, { sel: ['#presets'], up: 'section' },
      { sel: ['#objectives'], up: 'section' }, { sel: ['#warns'], up: 'section' }, { sel: ['.actions'] }, { sel: ['#remeasure', '#lang', '.tourHelp'] }],
  });
  const b = tour.button(t('helpTip')); $('lang').after(b);
  I18N.onChange(() => { b.title = t('helpTip'); if (tour.active) requestAnimationFrame(tour.paint); });
}

async function start() {
  I18N.init(ID);
  I18N.onChange(() => { prefsDirty.add('lang'); savePrefs(); });
  I18N.apply();
  I18N.select($('lang'));
  initTour();
  I18N.onChange(() => { setStatus(statusFn); render(); paintCards(); });
  $('remeasure').onclick = () => { resetHolds(); analyzeAll(); };
  $('filter').value = store.get('filter', 'all');
  $('filter').onchange = () => { store.set('filter', $('filter').value); render(); };
  $('vuCal').onchange = () => { L.setVuRef($('vuCal').value); store.set('vuRef', $('vuCal').value); render(); };
  $('applyAll').onclick = confirmApplyAll;
  $('undo').onclick = async () => { try { await session?.undo(); } catch (e) { setStatus(() => t('errorMsg', { msg: e.message })); } };
  $('trimZero').onclick = trimZero;
  $('busSel').onchange = bindBusMeter;
  $('inputSel').onchange = bindInput;
  window.addEventListener('pagehide', () => { stopInput(); });
  setStatus(() => t('connecting'));
  for (;;) {
    try { luna = await Luna.connect(); break; } catch (e) {
      setStatus(() => (e instanceof Luna.NotRunning ? t('waiting') : e.message));
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (await syncPrefs()) return;
  window.addEventListener('pagehide', flushPrefs);
  Luna.bindShortcuts(luna);
  await luna.sessions.ready();
  luna.sessions.focused.onChange(bindSession);
  luna.sessions.onChange(bindSession);
  luna.status.onChange(() => { if (luna.status.value === 'disconnected') setStatus(() => t('reconnecting')); });
  await bindSession();
  await fillInputs();
  tour.auto(1000);
}

start();
