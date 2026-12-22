# Contributing to Showby

Thank you for helping. Showby is small on purpose, so it helps to know what fits before you write code. Read [docs/architecture.md](docs/architecture.md) first: it says how the parts fit and which rules are fixed.

## What fits

Showby is one person's queue. Agents ask, that person answers, and each answer goes back to the agent that asked. It runs on the person's own machine or in their own Cloudflare account, with the same rules in both.

Good contributions:

- Bug fixes, especially in the rules: the queue, replacing asks, delivering answers, wakes.
- A recipe for another agent tool, checked against a real session (see [recipes/README.md](recipes/README.md)).
- Plugins for new kinds of file, and themes.
- Making it work better on Linux, macOS or Windows.
- Clearer messages, docs and errors.

Out of scope:

- A hosted service, accounts, or anything that holds other people's queues.
- Several approvers, votes or sign-off chains. There is one person, plus an optional reviewer who looks first.
- Editing media. Showby shows a take and records a judgement on it.

If you are unsure, open an issue and ask before you build.

## Setup

You need [Bun](https://bun.sh) 1.5.0 or later. Nothing else.

```sh
git clone https://github.com/tyrannyme/showby.git
cd showby
bun install
bun run dev            # runs showby serve from source
bun run build          # builds the page only, into packages/web/dist
bun run --filter @showby/web sample [remote|empty]   # serves it on sample data at :4747
bun run build:binary   # builds the page, then the showby binary for this machine
```

From source, the command line is `bun run apps/cli/src/main.ts <command>`.

## The checks

CI runs these on every pull request. Run them from the repository root before you push; all must pass.

```sh
bun install --frozen-lockfile
bun run fmt:check   # bun fmt
bun run lint        # bun lint
bun run check       # bun check
bun run test
```

Tests run on Linux, macOS and Windows, and so does `bun run --filter showby smoke`, which runs the built binary; formatting, lint and types on Linux. The binary leaves out the parts of Bun named in `UNUSED` in `apps/cli/scripts/build.ts`: code that starts using one works from source and fails in the binary, so take it off that list and add a step to `smoke.ts`. `bun run fmt` fixes formatting.

After a change to the page, `bun run site/readme.ts` remakes the README's pictures in `docs/images` and `bun run site/captures.ts` the site's, from the art in `site/harbour`; each needs Chrome and ImageMagick, and the build needs neither.

## Rules

- **Bun and TypeScript only.** Format, lint and type check with `bun fmt`, `bun lint` and `bun check`; do not add another formatter or linter.
- **No one-shot package runners.** Do not use `bunx`, `npx` or `pnpm dlx`, in code, scripts or docs. Add the tool as a dev dependency and run it from a package script.
- **The core stays pure.** `packages/core` and `packages/protocol` import nothing from Bun, Node or Cloudflare.
- **One way in.** Everything goes through the operations in `packages/protocol`.
- **shadcn uses Base UI.** Add a component with the project's own script, which uses the `base-nova` style:

  ```sh
  bun run --filter @showby/web shadcn add <name>
  ```

  Components land in `packages/web/src/components/ui/`, which the formatter and linter skip.

- **Plain words.** A message a person or an agent reads says what happened and what to do next.

## Pull requests

A pull request should include:

- What it changes and why, in a few sentences.
- A test for a rule it adds or changes.
- A screenshot or short recording for anything on the page.
- Updated docs or recipes if it changes a command, an operation or a rule.
- Passing checks.

Keep it to one change. A small pull request is reviewed sooner.

## Security

Do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).

## Licence

By contributing, you agree that your contributions are licensed under the [MIT licence](LICENSE).
