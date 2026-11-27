# Gain Staging · development

| File | |
|---|---|
| `manifest.json` | id `com.juanbru.gainstaging`, version |
| `index.html` | the page |
| `logic.js` | DOM-free logic, tested with `Luna.MockEngine` |
| `main.js` | UI |
| `presets.js` | preset values |
| `strings.js`, `i18n.js` | UI texts in 7 languages |
| `vendor/luna.global.js` | `@uaudio/luna-builder-sdk` 3.1.2 Update 1 |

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
