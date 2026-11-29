# Themes

A theme is a named set of CSS custom properties. It sets colours, type, the radius and the spacing unit. It never changes the layout (T2).

Showby ships two themes in `src/styles.css`:

| Id      | Scheme | Use               |
| ------- | ------ | ----------------- |
| `room`  | dark   | The default.      |
| `paper` | light  | For bright rooms. |

These ids are reserved. Settings choose which theme the page uses in light and in dark, and whether it follows the system.

## Adding a theme

Paste or upload a theme in **Settings → Themes**, or run `showby theme add <file>` (`showby theme new <id> --scheme light|dark` writes a complete file to start from; the guide for agents is [docs/themes.md](../../docs/themes.md)). Either form works:

```json
{
  "id": "slate",
  "name": "Slate",
  "scheme": "dark",
  "tokens": { "background": "#202226", "surface": "#26282d", "accent": "#7cc4fa" }
}
```

```css
--background: #202226;
--surface: #26282d;
--accent: #7cc4fa;
```

The page sets a custom theme's tokens on `:root`. The server refuses a new theme with a name that is not a token or a value of the wrong kind; a theme stored before that check may still hold one, and the page ignores an unknown token and drops a value containing `;`, `{`, `}`, `<` or `>`. Every token the theme leaves out comes from the built-in theme of the same scheme, so a theme can be as small as one colour.

## Tokens

The one list of tokens is `THEME_TOKENS` in `packages/protocol/src/themes.ts`: each token's name, what it sets, its kind and its value in both built-in themes. Validation, `showby theme tokens` and this table come from it, and a test fails if it and the built-in themes in `src/styles.css` disagree. Change the list and `src/styles.css` together, then copy `themeTokenTable()` here and into `docs/themes.md`.

Names are given without the leading `--`.

| Token               | Kind        | What it sets                                                                                | `room` (dark)                                                                                      | `paper` (light)                                                                                    |
| ------------------- | ----------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `background`        | colour      | The page around everything.                                                                 | `#181818`                                                                                          | `#ededed`                                                                                          |
| `foreground`        | colour      | Text and the main marks.                                                                    | `#e8e8e8`                                                                                          | `#161616`                                                                                          |
| `surface`           | colour      | Thin chrome at the edges: the top bar and the strip of the window.                          | `#1f1f1f`                                                                                          | `#e4e4e4`                                                                                          |
| `raised`            | colour      | Buttons, fields and key caps.                                                               | `#2a2a2a`                                                                                          | `#fafafa`                                                                                          |
| `stage`             | colour      | Behind a take. Keep it neutral; it surrounds the media being judged.                        | `#0e0e0e`                                                                                          | `#d6d6d6`                                                                                          |
| `line`              | colour      | Borders and rules.                                                                          | `#333333`                                                                                          | `#c9c9c9`                                                                                          |
| `dim`               | colour      | Secondary text: lanes, times, hints.                                                        | `#8c8c8c`                                                                                          | `#646464`                                                                                          |
| `accent`            | colour      | What the keyboard does next: the choice keys, focus and the playhead. The one brand colour. | `#f0b429`                                                                                          | `#b25f00`                                                                                          |
| `accent-foreground` | colour      | Text on the accent.                                                                         | `#181818`                                                                                          | `#ffffff`                                                                                          |
| `danger`            | colour      | Refusals, returns and destructive actions.                                                  | `#e5584f`                                                                                          | `#c0352b`                                                                                          |
| `ok`                | colour      | Answered asks in the record.                                                                | `#7fb069`                                                                                          | `#3f7a2b`                                                                                          |
| `type-ui`           | font family | The font family of the page.                                                                | `"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`       | `"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`       |
| `type-mono`         | font family | The font family of ids, prices, times and lanes.                                            | `"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace` | `"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace` |
| `radius`            | length      | The corner radius; smaller and larger radii are derived from it.                            | `0.25rem`                                                                                          | `0.25rem`                                                                                          |
| `space`             | length      | The spacing unit every gap and padding is a multiple of.                                    | `0.25rem`                                                                                          | `0.25rem`                                                                                          |

Keep the greys untinted. The page is a viewing room, and a tinted surround changes how a take looks.

The page ships Inter and JetBrains Mono with itself (from the `@fontsource-variable` packages, under the SIL Open Font License), so it never fetches a font from elsewhere and the installed app has them offline. A theme that names another family should name one the device has, with a fallback.

## Names for plugins

Plugins colour themselves with a few general names, which the page sets from the tokens above: `muted` is `raised`, `muted-foreground` is `dim`, `border` is `line`, `primary` and `ring` are `accent`, and `font-mono` is `type-mono`. A theme sets the tokens, never these names.
