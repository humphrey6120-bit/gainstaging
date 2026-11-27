# Gain Staging · desarrollo / development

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

## Publicar una versión / Releasing a version

1. Sube la versión en `manifest.json`, `package.json` y `?v=` de `index.html`. / Bump `manifest.json`, `package.json` and `?v=` in `index.html`.
2. `npm test` y / and `npx ua-builder pack`.
3. `git commit`, `git tag -a vX.Y.Z`, `git push origin main vX.Y.Z`.
4. `gh release create vX.Y.Z gainstaging.lunaaddon --title "Gain Staging X.Y.Z" --notes "…"` — UA Universe ofrece la última release. / UA Universe serves the latest release.

El icono es `icon.png` (1024 px), generado desde `icon.svg`. / The icon is `icon.png` (1024 px), made from `icon.svg`.
