# Themes, for agents

When the person asks for a new look for Showby ("make it calmer", "an Apple inspired theme", "match our brand"), you make a theme and switch the page to it with the `showby` command line. This guide says what a theme can change, the steps, and how to show the person the result.

## What a theme can change

A theme is a named set of CSS custom properties for one scheme, light or dark. It sets:

- the colours of the page, the chrome, buttons, borders, secondary text, the one accent, and the danger and ok marks;
- the two font families: the page's, and the one for ids, prices and times;
- the corner radius;
- the spacing unit.

It never changes the layout, the sizes of things, what is shown, or the full-size viewing room, which stays a neutral dark grey so a take is judged against a neutral surround. A token a theme leaves out comes from the built-in theme of its scheme: `room` (dark) or `paper` (light). Those two ids are reserved.

A backdrop for the empty queue is a separate thing from a theme: a picture that shows only when nothing waits, set with `showby backdrop set <file>` by the person or with the person's token. Asked for "a nice background", ask the person which picture to use rather than choosing art for them, unless they named or gave the file.

## The steps

```sh
showby theme new calm-light --scheme light    # writes calm-light.json, every token at paper's value
# edit the values in calm-light.json
showby theme add calm-light.json              # refuses what cannot work; warns about contrast
showby theme use calm-light                   # the page changes at once
```

`showby theme tokens` lists every token with what it colours and its built-in values. `showby theme check <file>` validates a file without adding it. `showby theme add` refuses, with exit code 2, a name that is not a token (and suggests the nearest real one) or a value of the wrong kind, one line per problem. Adding and using a theme need the person's own token or one with the `admin` scope; an agent's `ask` token is refused, so ask the person to run the two commands if that happens.

## The tokens

Names are given without the leading `--`.

| Token               | Kind        | What it sets                                                                                | `room` (dark)                                                                                      | `paper` (light)                                                                                    |
| ------------------- | ----------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `background`        | colour      | The page around everything.                                                                 | `#181818`                                                                                          | `#ededed`                                                                                          |
| `foreground`        | colour      | Text and the main marks.                                                                    | `#e8e8e8`                                                                                          | `#161616`                                                                                          |
| `surface`           | colour      | Thin chrome at the edges: the top bar and the strip of the window.                          | `#1f1f1f`                                                                                          | `#e4e4e4`                                                                                          |
| `raised`            | colour      | Buttons, fields and key caps.                                                               | `#2a2a2a`                                                                                          | `#fafafa`                                                                                          |
| `stage`             | colour      | Behind a take. Keep it neutral; it surrounds the media being judged.                        | `#0e0e0e`                                                                                          | `#d6d6d6`                                                                                          |
| `line`              | colour      | Borders and rules.                                                                          | `#333333`                                                                                          | `#c9c9c9`                                                                                          |
| `dim`               | colour      | Secondary text: lanes, times, hints.                                                        | `#929292`                                                                                          | `#5c5c5c`                                                                                          |
| `accent`            | colour      | What the keyboard does next: the choice keys, focus and the playhead. The one brand colour. | `#f0b429`                                                                                          | `#a25600`                                                                                          |
| `accent-foreground` | colour      | Text on the accent.                                                                         | `#181818`                                                                                          | `#ffffff`                                                                                          |
| `danger`            | colour      | Refusals, returns and destructive actions.                                                  | `#e86c64`                                                                                          | `#b9332a`                                                                                          |
| `ok`                | colour      | Answered asks in the record.                                                                | `#7fb069`                                                                                          | `#3b7128`                                                                                          |
| `type-ui`           | font family | The font family of the page.                                                                | `"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`       | `"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`       |
| `type-mono`         | font family | The font family of ids, prices, times and lanes.                                            | `"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace` | `"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace` |
| `radius`            | length      | The corner radius; smaller and larger radii are derived from it.                            | `0.25rem`                                                                                          | `0.25rem`                                                                                          |
| `space`             | length      | The spacing unit every gap and padding is a multiple of.                                    | `0.25rem`                                                                                          | `0.25rem`                                                                                          |

Colours may be hex, `rgb()`, `hsl()`, `oklch()`, `oklab()` or a common colour name. Lengths are a number with a unit, such as `0.5rem` or `8px`. A font family is a CSS font list; end it with a generic family such as `sans-serif`.

## From a brief to tokens

Translate the feeling of a brief, not its trademarks. Most briefs come down to five decisions:

1. **The greys.** Background, surface, raised, stage and line. Keep them close together and untinted or barely tinted: the page is a viewing room, and a tinted surround changes how a take looks. `stage` sits behind the media; keep it the most neutral of all.
2. **The text.** `foreground` and `dim`. Both must read on the background, the surface, raised buttons and the stage (4.5:1 or more).
3. **One accent.** The page keeps one accent for what the person does next: the choice keys, focus and the playhead. The accent token is the place for a brand colour, and nowhere else: never put it in the greys or the text. `accent-foreground` is the text on it.
4. **The type.** Name the fonts you want, then end the list with the fonts the page ships, `"Inter Variable", sans-serif` and `"JetBrains Mono Variable", monospace`, so the page looks right everywhere. A platform's own fonts appear only on that platform: `-apple-system` is San Francisco on a Mac or an iPhone and is skipped elsewhere.
5. **The shape.** A larger `radius` reads softer and more consumer; a smaller one reads more like a tool. Change `space` only a little, if at all: everything is measured in it.

## A worked example: "Apple inspired"

An Apple-like look is restrained greys, near-black text, system fonts, one blue accent and softer corners. These two themes come from a fresh agent given only "Make an Apple inspired theme for my Showby and switch to it." They make no claim of any affiliation.

The light one: Apple-like off-white page, near-black text, white buttons, a blue accent deep enough for white text on it, and red and green darkened until they read on the page.

```json
{
  "id": "aluminum-light",
  "name": "Aluminum Light",
  "scheme": "light",
  "tokens": {
    "background": "#f5f5f7",
    "foreground": "#1d1d1f",
    "surface": "#fafafa",
    "raised": "#ffffff",
    "stage": "#e5e5ea",
    "line": "#d2d2d7",
    "dim": "#606069",
    "accent": "#0066cc",
    "accent-foreground": "#ffffff",
    "danger": "#ba2823",
    "ok": "#267536",
    "type-ui": "-apple-system, BlinkMacSystemFont, \"Inter Variable\", sans-serif",
    "type-mono": "\"SF Mono\", Menlo, \"JetBrains Mono Variable\", monospace",
    "radius": "0.75rem",
    "space": "0.25rem"
  }
}
```

The dark one: charcoal rather than pure black, so the stage behind a take stays the darkest thing; a lighter blue accent with dark text on it, since white on the brighter blue fails the contrast check.

```json
{
  "id": "aluminum-dark",
  "name": "Aluminum Dark",
  "scheme": "dark",
  "tokens": {
    "background": "#161618",
    "foreground": "#f5f5f7",
    "surface": "#202022",
    "raised": "#2c2c2e",
    "stage": "#0d0d0e",
    "line": "#414146",
    "dim": "#a1a1a6",
    "accent": "#409cff",
    "accent-foreground": "#101114",
    "danger": "#ff6961",
    "ok": "#60d680",
    "type-ui": "-apple-system, BlinkMacSystemFont, \"Inter Variable\", sans-serif",
    "type-mono": "\"SF Mono\", Menlo, \"JetBrains Mono Variable\", monospace",
    "radius": "0.75rem",
    "space": "0.25rem"
  }
}
```

Both keep `space` as it is, name the platform's fonts first and end with the fonts the page ships (`"Inter Variable"` and `"JetBrains Mono Variable"`), so off a Mac or an iPhone the page still looks as intended. Both pass the contrast check with no warnings. Add and use them with:

```sh
showby theme add aluminum-light.json && showby theme use aluminum-light
showby theme add aluminum-dark.json && showby theme use aluminum-dark
```

## A light and a dark version

A theme is for one scheme. For both, make two themes with two ids, such as `calm-light` and `calm-dark`, add both, and use both:

```sh
showby theme new calm-light --scheme light
showby theme new calm-dark --scheme dark
# edit both files
showby theme add calm-light.json && showby theme use calm-light
showby theme add calm-dark.json && showby theme use calm-dark
```

Settings choose which theme the page uses in light and in dark, and whether it follows the system. `showby theme use` changes the theme for the theme's own scheme; if the person has set the page to stay in the other scheme, the command says so.

## Checking contrast

`showby theme check` and `showby theme add` compute the WCAG contrast of the pairs that matter and warn below the line:

- `foreground` and `dim` on `background`, `surface`, `raised` and `stage`: at least 4.5:1;
- `accent-foreground` on `accent`: at least 4.5:1;
- `accent` on `background` and `raised`, `danger` on `background`, `surface` and `raised`, and `ok` on `background` and `surface`: at least 4.5:1, since the page writes choice letters, refusals and answers in them.

They are warnings, not refusals, but fix them: a theme the person cannot read is worse than no theme. A colour in a form the check cannot compute (such as `lab()` or `color-mix()`) is reported as "could not check"; use hex, `rgb()`, `hsl()` or `oklch()` to have it checked.

## Showing the person

You cannot see the page, and the person may not be looking at it. After `showby theme use`:

- If you have a browser tool, open the page and take a capture.
- Either way, ask through Showby. `showby theme preview <id>` writes a page that shows the theme as the queue would, and prints the ask to make:

  ```sh
  showby theme preview calm-light
  showby ask "Keep the Calm light theme?" calm-light-preview.html --thing theme --choice Keep --choice Adjust --choice "Go back"
  ```

  On "Adjust", read the person's note, edit the file, `showby theme add` it again (the same id replaces it, and the page changes at once), and ask again with the same `--thing`. On "Go back", go back.

## Going back

```sh
showby theme use room     # the built-in dark theme
showby theme use paper    # the built-in light theme
showby theme remove calm-light    # removes it; if it was in use, its scheme goes back to the built-in one
```

`showby theme list` shows every theme and which are in use; `showby theme show <id>` prints every token of one.
