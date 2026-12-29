# Gain Staging

Free. Sets every track's input trim before you mix, without playing the session: drums by their peak, vocals, bass, guitars and keys by their VU level (0 VU = −18 dBFS). Pick a preset and apply it to one track or the whole session in one undo step; then it checks the master while you play.

![Gain Staging analysing a 30-track session: per-track peak, RMS, noise, status and trim proposal, with the master row, live meters and the Standard preset](.github/screenshots/gain-staging-main.png)

### What it does

- **Analyses every track's audio without playing it**: peak, average level (approximate RMS) and noise
  floor, including clip gain (and its envelope) and time-stretched clips.
- **Proposes each track's input trim** to reach the chosen preset's target peak, and applies it **per
  track** or **to the whole session** in a single undo step. It never raises noisy tracks.
- **Peak or VU per track**: drums and percussive tracks are judged by their peak, everything else by an
  approximate VU reading (loudest 300 ms, 0 VU = −18 dBFS). The mode is picked from the track name and
  you can change it with a click. Raising a track by VU never pushes its peak above −6 dBFS.
- **Low mode** for sustained low end (organ, B3, sub, drone): fine between −7 and −2 VU and never
  pushed up to 0 VU, because low end eats headroom.
- **VU calibration**: 0 VU = −18 dBFS (the usual) or −14 dBFS (drives hardware-modelled plug-ins
  harder).
- **Master**: measures the real output peak while playing (after its plug-ins) and proposes how much to
  raise or lower its trim to land inside the preset's range.
- **Live meters** for the master and for the track or bus selected in LUNA (one bar for mono, two for
  stereo), for a bus of your choice and for an input of your audio interface.
- Warnings: tracks above the reference, noisy tracks, mix-bus headroom.

Works with any interface LUNA uses (Apollo, or any other through Core Audio).

### Presets

![The Kick and bass preset: the whole kit lowered by one amount, limited by the loudest drum peak, and the bass trimmed so kick + bass read −5 VU](.github/screenshots/gain-staging-kick-bass.png)

| Preset | Peak per track | Mix bus (master) |
|---|---|---|
| **Standard** (default) | −14 dBFS | 10–15 dB headroom (peak between −15 and −10 dBFS) |
| **Trim per track** | −15 dBFS | below −3 dBFS; 3 dB bus margin |
| **Kick and bass** | the whole kit moves by one amount until the kick reads −7 VU; the bass until kick + bass read −5 VU; the rest as in Standard | 10–15 dB headroom |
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

### Picking up where you left off

You can stop halfway and carry on another day:

- **Applied trims are part of your LUNA session.** Save the session and they stay, even with the
  add-on closed or on another computer. When you open Gain Staging again it re-analyses the tracks
  with their current trims, so the tracks you already set show as OK and it only proposes what is left.
- **Your settings are kept in LUNA's own preferences**: the chosen preset, your Custom values, the
  table filter, the interface input and the language. Updating Gain Staging doesn't reset them.
- **For each session**, the add-on also remembers on your computer the tracks you excluded, the
  Peak/VU modes you changed by hand and the bus you picked.
- On a different computer the trims come with the session, but those settings start from their
  defaults (Peak/VU from the track names, every track included).

### What's new

**1.4.0**
- **Low** mode (third option next to Peak and VU) for organ, B3, sub and drone tracks: fine between
  −7 and −2 VU, never raised to 0 VU.
- The VU calibration help explains why another meter can read 1–2 dB differently (300 ms here, 400 or
  500 ms on other meters).
- Listed under Workflow as well as Mixing & Mastering.

**1.3.0**
- **Kick and bass** preset: the whole drum kit moves by the same amount (its balance doesn't change)
  until the kick reads −7 VU, then the bass until kick and bass together read −5 VU.
- **VU calibration**: 0 VU = −18 or −14 dBFS.

**1.2.4**
- Version number update so UA Universe picks up the latest release. No change in how it works.

**1.2.1**
- Your settings are kept in LUNA, so updating the add-on doesn't reset them.
- The tutorial doesn't come back after an update once you have closed it.
- Built with the LUNA Builder SDK 3.1.3, for LUNA 3.1.3.

**1.2.0**
- Peak or VU per track, picked from the track name; click to change it.

### Installing

Download **`gainstaging.lunaaddon`** from the [latest release](https://github.com/humphrey6120-bit/gainstaging/releases/latest) and double-click it; LUNA asks to
add it. Open it from **Add Ons > Windows > Gain Staging**. Requires LUNA 3.1.2 or later.

### Languages

Español, English, Català, Français, Deutsch, Italiano and Português (selector at the top right).
The Catalan, French, German, Italian and Portuguese translations have not yet been reviewed by native speakers.

### Limitations

- RMS and noise are **estimates** from LUNA's waveform overview; the peak is exact.
- The master, buses and input are only measured **while the session plays**.
- The master trim sits before its plug-ins: with compression or saturation, the output peak moves less than the trim.

---

## Licence

Gain Staging is released under the **Apache License 2.0** (see `LICENSE` and `NOTICE`).
It includes Universal Audio's `@uaudio/luna-builder-sdk`, also Apache 2.0: see `vendor/LICENSE` and `vendor/NOTICE`.

For development, see [DEVELOPING.md](DEVELOPING.md).

© 2026 Juan Bru
