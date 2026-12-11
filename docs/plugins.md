# Plugins

A plugin is an addition the person turns on. Showby has two kinds, and both talk to Showby the same way everything else does: through the operations in `packages/protocol`.

1. **Modules the page loads.** A folder with a manifest (`showby.json`) and a plain ES module. The page loads the module and hands it a DOM element and a context, to show a new kind of file, to add a control to an ask or to add a panel.
2. **Outside programs that follow the feed.** Anything that would run on a server (a notification, a check, a custom wake) is a separate program. It follows `events` and calls operations with a token.

No plugin code runs on the server. A plugin's files are stored in the record like a take's bytes and served from `/plugins/<id>/`, so plugins work the same on a person's machine and on Cloudflare.

The guide to writing one is [packages/plugin/README.md](../packages/plugin/README.md). The first-party plugins are in [plugins/](../plugins): `markdown` (a viewer with its own price), `rating` (a control that answers), `loop` (a control that only inspects), `lane-history` (a panel), and [examples/notify](../plugins/examples/notify) (an outside program).

## The manifest

```json
{
  "id": "markdown",
  "name": "Markdown",
  "version": "1.0.0",
  "description": "Shows Markdown files as formatted text.",
  "entry": "index.js",
  "kinds": [
    {
      "kind": "doc",
      "name": "Markdown",
      "match": { "ext": [".md"], "mime": ["text/markdown"] },
      "price": 30
    }
  ],
  "controls": [{ "id": "score", "name": "Score", "kinds": ["clip"], "answers": true }],
  "panels": [{ "id": "history", "name": "Lane history", "slot": "ask.below" }]
}
```

| Field         | Required | Meaning                                                                                                                                                    |
| ------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | yes      | `[a-z0-9][a-z0-9-]*`, up to 63 characters.                                                                                                                 |
| `name`        | yes      | Shown in Settings and in the note when the plugin fails.                                                                                                   |
| `version`     | yes      | Installing a new version, or the same one again, makes the page load the module afresh.                                                                    |
| `description` | no       | One sentence for Settings.                                                                                                                                 |
| `entry`       | no       | Path of the ES module in the folder. Without it the plugin only declares kinds and prices.                                                                 |
| `kinds`       | no       | New kinds of file. A file whose extension or MIME type matches gets the kind `"<id>/<kind>"` and costs `price` seconds.                                    |
| `controls`    | no       | Controls on an ask. `kinds` lists the file kinds it applies to (built-in or plugin kinds); without it, every ask. `answers: true` lets it give a verdict.  |
| `panels`      | no       | Panels. `slot` is `queue.side` (beside the queue), `queue.empty` (on the empty queue), `ask.below` (under the ask in front) or `page` (a page of its own). |

The schema is `PluginManifest` in `packages/protocol/src/model.ts`. The core reads `kinds` as data to price files, so pricing never runs plugin code.

## The module and its three contexts

The module's default export is an object with `viewers`, `controls` and `panels`, each keyed by the local name from the manifest. Each value is a mount function: `(element, context) => unmount | void`. The page gives every part its own element and calls the unmount when the ask or file changes or the part leaves the screen.

- **ViewerContext**, for a file of the plugin's kind: the `ask`, the `file`, the `url` of its bytes, the shared `playback`, whether it is `focused`, and `subscribe` for changes of focus or theme. A viewer that plays joins `playback` with its length, its own time if it can tell it, and whether it is `audible`: the transport takes its time from the member that is heard and never seeks it or changes its rate to follow a clock.
- **ControlContext**, for each ask the control applies to: the `ask`, the `playback`, `fileUrl(index)`, and `answer(value, text?)`. An answer becomes the verdict `{ kind: "custom", control: "<id>/<control id>", value, text }` and reaches the agent like any other.
- **PanelContext**: the `client` with every operation, the `ask` when the panel sits on one, and `onEvent` for the live feed.

The types are in `packages/plugin/src/index.ts`. Modules are loaded with `import()` from `/plugins/<id>/<entry>` without a bundler, so first-party plugins are plain JavaScript with JSDoc types, checked with `tsc -p plugins`.

## The empty queue's slot

A panel in `queue.empty` sits under the words of the empty queue, over the person's backdrop when there is one, and only while nothing waits.
It gets no `ask`. Keep it small and quiet: plain text in the theme's colours, nothing that competes with the words.
It leaves the moment an ask arrives, with the backdrop, so nothing of it is ever beside a take.

## When a plugin fails

A plugin can never break the page. The page loads each enabled plugin's module once, with a 10-second limit. If the module fails to load, is late, does not export what its manifest declares, or throws while mounting, while unmounting, from a listener it gave the page, or later from its own timers and handlers, the page marks the plugin failed for the rest of the visit:

- a viewer shows the built-in view of the file, with a small note naming the plugin;
- its controls and panels disappear;
- Settings shows the plugin as failed, with the reason.

The queue carries on. Reloading the page tries the plugin again; so does installing a new version.

## Security

A plugin module runs in the page with the person's access: it can read every take, call every operation the person can, and answer asks for them. Showby does not fence it in, so only the person can turn a plugin on, and they should install only plugins they have read or trust, as with a browser extension. An outside program has only the scopes of the token it is given; give it the narrowest that works, such as `watch` for a notifier.
