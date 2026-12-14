# Local display fonts (Mini Settings)

Self-hosted under `/mini-assets/fonts/` so CSP `font-src 'self'` works on desktop and mobile.

| File | Family used in CSS | Source |
| --- | --- | --- |
| `MapleMono-CN-Regular.woff2` | `MiniMapleCN` | [Maple Mono CN](https://github.com/subframe7536/maple-font) (OFL) |
| `SarasaMonoSC-Regular.woff2` | `MiniSarasaMono` | [Sarasa Gothic / Mono SC](https://github.com/be5invis/Sarasa-Gothic) (OFL) |
| `JetBrainsMono-*.woff2` | (optional legacy) | JetBrains Mono — not used by current 3 presets |

Presets: `default` · `maple` · `sarasa`.

`scripts/deploy-mini.sh` copies `terminal-web/dist/mini-assets/` recursively after `npm run build`.
