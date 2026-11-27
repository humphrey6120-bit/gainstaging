# Gain Staging · 1.0.1

Add On para **LUNA** (Universal Audio) que ajusta el nivel de entrada de cada pista antes de mezclar.
*An Add On for Universal Audio's **LUNA** that sets each track's input level before mixing. English below.*

---

## Español

### Qué hace

- **Analiza el audio de cada pista sin reproducir**: pico, nivel medio (RMS aproximado) y ruido de fondo,
  teniendo en cuenta la ganancia de clip (también su envolvente) y los clips con time-stretch.
- **Propone el trim de entrada** de cada pista para llevarla al pico objetivo del preset elegido, y lo
  aplica **por pista** o **a toda la sesión** en un solo paso de deshacer. No sube pistas ruidosas.
- **Máster**: mide el pico real a la salida mientras suena (después de sus plug-ins) y propone cuánto
  subir o bajar su trim para quedar dentro del rango del preset.
- **Medidores en vivo** del máster y de la pista o bus seleccionado en LUNA (una barra si es mono, dos si
  es estéreo), del bus que elijas y de una entrada de tu interfaz.
- Avisos: pistas por encima de la referencia, pistas ruidosas, margen del bus de mezcla.

Funciona con cualquier interfaz que use LUNA (Apollo o cualquier otra por Core Audio).

### Presets

| Preset | Pico por pista | Bus de mezcla (máster) |
|---|---|---|
| **Estándar** (por defecto) | −14 dBFS | 10–15 dB de headroom (pico entre −15 y −10 dBFS) |
| **Trim por pista** | −15 dBFS | por debajo de −3 dBFS; 3 dB de margen en buses |
| **Mezcla y máster** | −10 dBFS | pico entre −6 y −3 dBFS |
| **Personalizado** | tus valores | tus valores |

Todos usan una tolerancia de ±3 dB (en Personalizado la eliges tú). Personalizado guarda en tu equipo el
pico objetivo, la tolerancia, el headroom mínimo y máximo del máster y el margen de bus.

### Cómo se usa

1. Abre tu sesión en LUNA y abre **Gain Staging** desde el menú de Add Ons.
2. Elige un preset. La tabla muestra cada pista con su bus, su pico, su estado y la propuesta.
3. Aplica las propuestas pista a pista o con **Aplicar a toda la sesión**. Todo se deshace con
   **Deshacer** (o Cmd+Z en LUNA).
4. Reproduce la mezcla y mira la fila **Máster**: si se sale del rango, aplica su propuesta y vuelve a
   reproducir (con compresores o cinta en el máster puede hacer falta una segunda pasada).

Con la casilla de cada fila puedes excluir pistas del análisis. **Volver a medir** analiza la sesión otra vez.

### Instalación

Haz doble clic en **`gainstaging.lunaaddon`**: LUNA lo instala y aparece en el menú de Add Ons.
Necesita LUNA 3.1.2 o posterior.

### Idiomas

Español, English, Català, Français, Deutsch, Italiano y Português (selector arriba a la derecha).
Las traducciones al catalán, francés, alemán, italiano y portugués no las ha revisado todavía un hablante nativo.

### Limitaciones

- El RMS y el ruido son **estimaciones** a partir de la vista general de la forma de onda de LUNA; el pico es exacto.
- El máster, los buses y la entrada solo se miden **mientras suena** la sesión.
- El trim del máster va antes de sus plug-ins: con compresión o saturación, el pico de salida cambia menos que el trim.

---

## English

### What it does

- **Analyses every track's audio without playing it**: peak, average level (approximate RMS) and noise
  floor, including clip gain (and its envelope) and time-stretched clips.
- **Proposes each track's input trim** to reach the chosen preset's target peak, and applies it **per
  track** or **to the whole session** in a single undo step. It never raises noisy tracks.
- **Master**: measures the real output peak while playing (after its plug-ins) and proposes how much to
  raise or lower its trim to land inside the preset's range.
- **Live meters** for the master and for the track or bus selected in LUNA (one bar for mono, two for
  stereo), for a bus of your choice and for an input of your audio interface.
- Warnings: tracks above the reference, noisy tracks, mix-bus headroom.

Works with any interface LUNA uses (Apollo, or any other through Core Audio).

### Presets

| Preset | Peak per track | Mix bus (master) |
|---|---|---|
| **Standard** (default) | −14 dBFS | 10–15 dB headroom (peak between −15 and −10 dBFS) |
| **Trim per track** | −15 dBFS | below −3 dBFS; 3 dB bus margin |
| **Mix and master** | −10 dBFS | peak between −6 and −3 dBFS |
| **Custom** | your values | your values |

All use a ±3 dB tolerance (you set it in Custom). Custom saves the target peak, tolerance, minimum and
maximum master headroom and bus margin on your computer.

### How to use it

1. Open your session in LUNA and open **Gain Staging** from the Add Ons menu.
2. Pick a preset. The table lists each track with its bus, peak, state and proposal.
3. Apply proposals one track at a time or with **Apply to whole session**. Everything can be undone
   with **Undo** (or Cmd+Z in LUNA).
4. Play the mix and check the **Master** row: if it is out of range, apply its proposal and play again
   (with compressors or tape on the master a second pass may be needed).

Use each row's checkbox to exclude tracks. **Measure again** re-analyses the session.

### Installing

Double-click **`gainstaging.lunaaddon`**: LUNA installs it and it appears in the Add Ons menu.
Requires LUNA 3.1.2 or later.

### Languages

Español, English, Català, Français, Deutsch, Italiano and Português (selector at the top right).
The Catalan, French, German, Italian and Portuguese translations have not yet been reviewed by native speakers.

### Limitations

- RMS and noise are **estimates** from LUNA's waveform overview; the peak is exact.
- The master, buses and input are only measured **while the session plays**.
- The master trim sits before its plug-ins: with compression or saturation, the output peak moves less than the trim.

---

## Para desarrollo / For development

| Archivo / File | |
|---|---|
| `manifest.json` | id `com.juanbru.gainstaging`, versión / version |
| `index.html` | la página / the page |
| `logic.js` | lógica sin DOM, probada con `Luna.MockEngine` / DOM-free logic, tested with `Luna.MockEngine` |
| `main.js` | pantalla / UI |
| `presets.js` | valores de los presets / preset values |
| `strings.js`, `i18n.js` | textos en 7 idiomas / texts in 7 languages |
| `vendor/luna.global.js` | `@uaudio/luna-builder-sdk` 3.1.2 Update 1 |

```sh
npm install
npm test                 # 48 pruebas / tests, sin LUNA / no LUNA needed
npx ua-builder serve     # http://localhost:8790/ (con LUNA abierto / with LUNA running)
npx ua-builder pack      # crea / builds gainstaging.lunaaddon
```

Al cambiar la versión, actualiza también `?v=` en los `<script>` de `index.html` (evita que LUNA use una copia en caché).
*When bumping the version, also update `?v=` on the `<script>` tags in `index.html` (stops LUNA using a cached copy).*

## Licencia / Licence

Gain Staging se publica bajo la **Apache License 2.0** (ver `LICENSE` y `NOTICE`).
Incluye `@uaudio/luna-builder-sdk` de Universal Audio, también Apache 2.0: ver `vendor/LICENSE` y `vendor/NOTICE`.

*Gain Staging is released under the **Apache License 2.0** (see `LICENSE` and `NOTICE`).
It includes Universal Audio's `@uaudio/luna-builder-sdk`, also Apache 2.0: see `vendor/LICENSE` and `vendor/NOTICE`.*

© 2026 Juan Bru
