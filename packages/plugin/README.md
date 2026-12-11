# @showby/plugin

The types a Showby plugin is written against, and a ten-minute guide to writing one.

A plugin adds to the page: a **viewer** for a new kind of file, a **control** that plays, inspects or answers an ask, or a **panel**. It is a folder with a manifest, `showby.json`, and a plain ES module. The page loads the module from `/plugins/<id>/<entry>` and calls its mount functions with a DOM element, so you can use any framework or none. Showby works the same on a person's machine and on Cloudflare, because no plugin code ever runs on the server.

To act on the queue from outside the page (notifications, checks, custom wakes), write an outside program instead: see [docs/plugins.md](../../docs/plugins.md) and [plugins/examples/notify](../../plugins/examples/notify).

## 1. The folder

```
stars/
  showby.json
  index.js
```

Every file in the folder is uploaded and served from `/plugins/stars/`. Relative imports between your files work, because the browser resolves them against the entry's URL.

## 2. The manifest

```json
{
  "id": "stars",
  "name": "Stars",
  "version": "1.0.0",
  "description": "Answer with one to three stars.",
  "entry": "index.js",
  "controls": [{ "id": "stars", "name": "Stars", "answers": true }]
}
```

| Field      | Meaning                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| `id`       | Lower case, digits and `-`. Names the plugin everywhere: `/plugins/<id>/`, kinds, controls.                               |
| `entry`    | The module, relative to the folder. Leave it out for a plugin that only declares kinds and their prices.                  |
| `kinds`    | `{ kind, name, match: { ext?, mime? }, price }`. A file of the kind is `"<id>/<kind>"`.                                   |
| `controls` | `{ id, name, kinds?, answers? }`. `kinds` limits it to asks with a file of those kinds.                                   |
| `panels`   | `{ id, name, slot }`. The slot is `queue.side`, `queue.empty` (on the empty queue, with no `ask`), `ask.below` or `page`. |

The full shape is `PluginManifest` in `@showby/protocol`.

## 3. The module

The default export is an object of mount functions, keyed by the ids in the manifest. Each one gets an element and a context, and may return a function that cleans up.

```js
// stars/index.js
/** @type {import("@showby/plugin").PluginModule} */
export default {
  controls: {
    stars(element, context) {
      const buttons = [1, 2, 3].map((n) => {
        const button = document.createElement("button");
        button.textContent = "★".repeat(n);
        button.style.cssText = "color: var(--foreground); border: 1px solid var(--border)";
        button.onclick = () => context.answer({ stars: n }, `${n} stars`);
        return button;
      });
      element.append(...buttons);
      return () => element.replaceChildren();
    },
  },
};
```

Write plain JavaScript. The page loads your file as it is, with no bundler, so it cannot import `@showby/plugin` or any npm package by name. Types come from JSDoc (`@type {import("@showby/plugin").PluginModule}`), which editors and `tsc --checkJs` understand. `definePlugin()` exists for plugins built with a bundler; it returns its argument, so the plain object is exactly the same. If you prefer TypeScript or a framework, bundle to one ES module and point `entry` at it.

The three contexts:

- **`ViewerContext`**: `ask`, `file`, `url` (the file's bytes, same origin, with Range), `playback`, `focused`, and `subscribe` for changes of focus or theme. A viewer with its own clock calls `playback.join(...)` so the shared transport drives it and options play in step.
- **`ControlContext`**: `ask`, `playback`, `fileUrl(index)`, and `answer(value, text?)` for controls declared with `"answers": true`.
- **`PanelContext`**: `client` (every operation in Showby, with the person's access), `ask` when the panel sits on one, and `onEvent` for the live feed.

Use the page's CSS custom properties (`--foreground`, `--background`, `--muted`, `--muted-foreground`, `--border`, `--primary`, `--font-mono`) and no colours of your own, so the plugin looks at home in every theme. The page uses letters, digits, `Space`, arrows, `,` `.` `\` `[` `]` `/` `0` and `Backspace`; give your keys a modifier (the first-party plugins use `Shift+digit` and `Alt+letter`) and ignore presses inside text fields. Shift+digit needs care: on layouts such as AZERTY a digit itself is typed with Shift, so the press the page reads as "show file 1" also has `shiftKey` and `code: "Digit1"`. Ignore the press when `event.key` is already a digit; people on such a layout can still click.

## 4. Install it

```sh
showby plugin add ./stars             # uploads the folder, turned off; installing again replaces it
showby plugin enable stars            # turn it on
showby plugin add ./stars --enable    # or both at once
showby plugin list
showby plugin disable stars           # or remove
```

The person turns a plugin on; nothing turns on by itself, and `showby plugin add` says so and prints the command that does. The page picks up the change at once.

## Prices for new kinds

The price of a file is the seconds of attention it costs, and the queue's window is a budget of those seconds. A kind's `price` in the manifest is what one file of that kind costs. The server reads it as data when an ask arrives: a file whose extension or MIME type matches an enabled plugin's kind gets the kind `"<id>/<kind>"` and that price. Pick a price close to how long a person needs to judge one such file. Files of a kind no enabled plugin declares cost `price.unknown` from the settings.

## What a custom verdict looks like to the agent

`context.answer({ stars: 3 }, "3 stars")` gives the ask this verdict:

```json
{ "kind": "custom", "control": "stars/stars", "value": { "stars": 3 }, "text": "3 stars" }
```

It reaches the agent like any other answer: as a letter from `showby answers` or `inbox`, and through a wake. `value` must be JSON. Write `text` as a short sentence a person or agent can read without knowing your plugin. `answer` returns a promise that rejects with the server's reason if the answer was refused, for example because the ask was replaced.

## When it fails

If your module fails to load, takes longer than 10 seconds, or throws while mounting, from a listener, or later from its own code, the page switches the plugin off for the rest of the visit: a viewer falls back to the built-in view with a short note naming the plugin, and its controls and panels disappear. Settings shows why. The queue carries on.

## What a plugin can do

A plugin runs in the page with the person's access. It can read every take, call every operation, and answer for the person. Install only plugins you have read or trust, as you would a browser extension.
