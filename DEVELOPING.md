# Gain Staging · development

| File | |
|---|---|
| `manifest.json` | id `com.juanbru.gainstaging`, version |
| `index.html` | the page |
| `logic.js` | DOM-free logic, tested with `Luna.MockEngine` |
| `main.js` | UI |
| `presets.js` | preset values |
| `strings.js`, `i18n.js` | UI texts in 7 languages |
| `vendor/luna.global.js` | `@uaudio/luna-builder-sdk` 3.1.3 |

```sh
npm install
npm test                 # 48 tests, no LUNA needed
npx ua-builder serve     # http://localhost:8790/ (with LUNA running)
npx ua-builder pack      # builds gainstaging.lunaaddon
```

When bumping the version, also update `?v=` on the `<script>` tags in `index.html` (stops LUNA using a cached copy).

## Releasing a version

1. Bump `manifest.json`, `package.json` and `?v=` in `index.html`.
2. `npm test` and `npx ua-builder pack`.
3. `git commit`, `git tag -a vX.Y.Z`, `git push origin main vX.Y.Z`.
4. `gh release create vX.Y.Z gainstaging.lunaaddon --title "Gain Staging X.Y.Z" --notes "…"`. UA Universe serves the latest release, and its listing text comes from the README at that release's tag.

The icon is `icon.png` (1024 px), made from `icon.svg`.

## What is saved where

- **Settings** (`preset`, `custom`, `filter`, `input`, `lang`, and `tourSeen` once the tutorial is closed): `localStorage` (`<id>.<key>`), read when the page opens, and a copy in LUNA as one record `prefs` in `luna.storage.context('<id>')` (SDK 3.1.3), which survives an update of the add-on; `localStorage` need not. On connect, values in LUNA that are missing or different here are copied to `localStorage` and the page reloads once to apply them; keys only found here are sent to LUNA. A key changed in the page before it connected keeps its new value. Changes are written to LUNA 300 ms later, and at once on `pagehide`. Per-session keys (`excl.<session>`, `modes.<session>`, `bus.<session>`) stay in `localStorage` only.
- The manifest sets `unload_on_close`: since LUNA 3.1.3 a closed window Add On is unloaded unless it says `false`.
