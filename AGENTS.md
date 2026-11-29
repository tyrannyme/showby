# Showby

One queue where AI agents show a person what they made and ask one question about it. Read [docs/architecture.md](docs/architecture.md) before changing anything; it says how the parts fit and which rules are fixed.

## Layout

| Path                | What it holds                                                      |
| ------------------- | ------------------------------------------------------------------ |
| `packages/protocol` | The shared shapes, the list of operations, and the client.         |
| `packages/core`     | The rules, written against a SQLite interface. No runtime APIs.    |
| `packages/server`   | The HTTP app over the core. Runs on Bun and on Cloudflare Workers. |
| `packages/web`      | The page: React, Tailwind, shadcn on Base UI.                      |
| `packages/plugin`   | The types a plugin's module is written against.                    |
| `apps/cli`          | The `showby` binary: commands, the waker, and the local host.      |
| `apps/cloudflare`   | The Cloudflare host: a Worker, a Durable Object and R2.            |
| `plugins/`          | First-party plugins.                                               |
| `recipes/`          | One short recipe per agent tool for asking and being woken.        |
| `scripts/`          | The install scripts, also served from the site.                    |
| `SETUP.md`          | The guide an agent follows when told "Set this up".                |

## Commands

Run these from the repository root. All four must pass before a change is done.

```sh
bun install
bun run fmt:check   # oxfmt
bun run lint        # oxlint
bun run check       # tsc
bun test
```

## Rules

- **Bun and TypeScript only.** Use Bun as the runtime, package manager and test runner. Lint with oxlint and format with oxfmt.
- **No one-shot package runners.** Do not use `bunx`, `npx` or `pnpm dlx`. Add a tool as a dev dependency and run it from a package script.
- **The core stays pure.** `packages/core` and `packages/protocol` import nothing from Bun, Node or Cloudflare, so the same rules run on every host.
- **One way in.** Everything talks to Showby through the operations in `packages/protocol`. Do not add a second path to the data.
- **Tests carry requirement ids.** A test that covers a product requirement starts its name with the id, such as `A3: a fifth ask from one lane is refused`.
- **shadcn uses Base UI.** Add components with `bun run --filter @showby/web shadcn add <name>`; the style is `base-nova`.
- **Internal packages ship source.** They export `./src/index.ts` and have no build step.
- **Plain words.** Messages a person or an agent reads say what happened and what to do next.
