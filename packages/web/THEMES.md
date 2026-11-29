# Themes

A theme is a named set of CSS custom properties. It sets colours, type, the radius and the spacing unit. It never changes the layout (T2).

Showby ships two themes in `src/styles.css`:

| Id      | Scheme | Use               |
| ------- | ------ | ----------------- |
| `room`  | dark   | The default.      |
| `paper` | light  | For bright rooms. |

These ids are reserved. Settings choose which theme the page uses in light and in dark, and whether it follows the system.

## Adding a theme

Paste or upload a theme in **Settings → Themes**, or run `showby theme add <file>`. Either form works:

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

The page sets a custom theme's tokens on `:root`. A token it does not know is ignored, and a value containing `;`, `{`, `}`, `<` or `>` is dropped. Every token the theme leaves out comes from the built-in theme of the same scheme, so a theme can be as small as one colour.

## Tokens

Names are given without the leading `--`.

### Colours

| Token               | What it colours                                                       |
| ------------------- | --------------------------------------------------------------------- |
| `background`        | The page around everything.                                           |
| `foreground`        | Text and the main marks.                                              |
| `surface`           | Thin chrome at the edges: the top bar and the strip of the window.    |
| `raised`            | Buttons, fields and key caps.                                         |
| `stage`             | Behind a take. Keep it neutral; it surrounds the media being judged.  |
| `line`              | Borders and rules.                                                    |
| `dim`               | Secondary text: lanes, times, hints.                                  |
| `accent`            | What the keyboard does next: the choice keys, focus and the playhead. |
| `accent-foreground` | Text on the accent.                                                   |
| `danger`            | Refusals, returns and destructive actions.                            |
| `ok`                | Answered asks in the record.                                          |

Keep the greys untinted. The page is a viewing room, and a tinted surround changes how a take looks.

### Type

| Token       | What it sets                                     | Built-in value                            |
| ----------- | ------------------------------------------------ | ----------------------------------------- |
| `type-ui`   | The font family of the page.                     | `"Inter Variable", ui-sans-serif`         |
| `type-mono` | The font family of ids, prices, times and lanes. | `"JetBrains Mono Variable", ui-monospace` |

The page ships Inter and JetBrains Mono with itself (from the `@fontsource-variable` packages, under the SIL Open Font License), so it never fetches a font from elsewhere and the installed app has them offline. A theme that names another family should name one the device has, with a fallback.

### Shape and spacing

| Token    | What it sets                                                     | Built-in value |
| -------- | ---------------------------------------------------------------- | -------------- |
| `radius` | The corner radius; smaller and larger radii are derived from it. | `0.25rem`      |
| `space`  | The spacing unit every gap and padding is a multiple of.         | `0.25rem`      |

## Names for plugins

Plugins colour themselves with a few general names, which the page sets from the tokens above: `muted` is `raised`, `muted-foreground` is `dim`, `border` is `line`, `primary` and `ring` are `accent`, and `font-mono` is `type-mono`. A theme sets the tokens, never these names.
