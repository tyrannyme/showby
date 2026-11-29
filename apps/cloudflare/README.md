# Showby on Cloudflare

This runs Showby in your own Cloudflare account. Your machines then need only the `showby` command line (W2).

## What gets created

- **A Worker called `showby`.** It takes every request, the page included, and hands it to the queue.
- **One Durable Object, `Queue`, with SQLite storage.** There is a single instance, and it holds the whole record: asks, answers, the feed, tokens, settings, themes and plugins. It also holds the live WebSockets the page listens on. They hibernate, so an idle page costs nothing.
- **An R2 bucket called `showby`.** It holds the bytes of takes and plugins, stored by SHA-256.
- **The page's files,** uploaded as the Worker's static assets from `packages/web/dist`.
- **One secret, `SHOWBY_PERSON_TOKEN`.** Until it is set to a real secret, the copy refuses everything, the page included (W6).

Plugins are files in R2, served from `/plugins/<id>/`, the same as on your own machine (X5).

## Deploy by hand

You need a Cloudflare account (the free plan works), [Bun](https://bun.sh) and Node.js. Run these from the repository root:

```sh
bun install
apps/cloudflare/node_modules/.bin/wrangler login
bun run --filter @showby/cloudflare deploy    # builds the page, then deploys
```

Wrangler creates the R2 bucket and the Durable Object on the first deploy. It prints your address, such as `https://showby.<your-subdomain>.workers.dev`. To use your own domain instead, see [custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).

## Set the token

The person token acts as you. It is a random secret of at least 24 characters. Showby refuses anything shorter, and anything containing `change-me` or `replace`.

```sh
openssl rand -base64 32     # keep this somewhere safe
cd apps/cloudflare && node_modules/.bin/wrangler secret put SHOWBY_PERSON_TOKEN
```

A new secret takes effect at once, with no redeploy. To change it, run `secret put` again; the old token then stops working. Make tokens for agents with `showby token new`, so that agents never hold the person token (W5).

For `wrangler dev`, copy `.dev.vars.example` to `.dev.vars` and put a real secret in it.

## Point the command line at it

```sh
showby login https://showby.<your-subdomain>.workers.dev --token <person token>
showby token new my-agent --scope ask      # give this one to an agent
```

On another machine, an agent needs only `showby login <url> --token <agent token>`, or `SHOWBY_URL` and `SHOWBY_TOKEN` in its environment. Open the address in a browser and sign in with the person token to answer.

## What it costs

On the Workers Free plan, as the documentation says today:

| Part                    | Free allowance                                                                          | What uses it                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Worker requests         | 100,000 a day, 10 ms CPU each                                                           | every request; the Worker only forwards it                                      |
| Durable Object requests | 100,000 a day                                                                           | every request, page files included; 20 incoming WebSocket messages count as one |
| Durable Object duration | 13,000 GB-s a day                                                                       | wall-clock time while a request is in flight, at 128 MB                         |
| SQLite                  | 5 million rows read and 100,000 written a day; 5 GB stored                              | the record                                                                      |
| R2                      | 10 GB-month stored; 1 million writes and 10 million reads a month; no charge for egress | takes and plugins                                                               |
| Static assets           | free and unlimited                                                                      | not reached: page files go through the queue (see below)                        |

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [R2 pricing](https://developers.cloudflare.com/r2/pricing/), [static assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/).

One person's queue fits well inside this. Watch one thing: **duration.** The object is billed for every second it has a request open. That includes `inbox` and `events` calls that `wait` up to 55 seconds. A waker that long-polls all day keeps the object awake around the clock. That comes to about 11,000 of the 13,000 free GB-s. A hibernating WebSocket at `/api/live` costs nothing while idle. So on Cloudflare the waker should listen there and call `inbox` when the sequence number moves.

The page's files go through the Durable Object, not straight from the assets service. That is how an unconfigured copy refuses them too. It costs one object request per file, and a page load is a handful of files.

## Uploading large takes

Cloudflare limits the size of a request body. The limit depends on the plan of the zone the request arrives on, not the Workers plan ([source](https://developers.cloudflare.com/workers/platform/limits/#request-limits)):

| Plan       | Largest request body         |
| ---------- | ---------------------------- |
| Free, Pro  | 100 MB                       |
| Business   | 200 MB                       |
| Enterprise | up to 5 GB (more on request) |

The documentation does not name a limit for `workers.dev`; assume 100 MB. A minute of 4K ProRes is well over that; a few minutes of compressed 1080p video is not.

Inside the Worker, an upload is streamed into R2 and never held whole in memory. Each 8 MiB part goes up as a multipart upload, which is completed only after the SHA-256 checks out and aborted otherwise. So the 128 MB memory limit does not cap the size of a take. Only the request body limit does.

**Recommendation:** for takes over about 90 MB, upload in parts. Add one operation pair to the protocol: `PUT /api/blobs/<sha256>/parts/<n>` for each part, then a call that completes the upload. On Cloudflare the parts map straight onto an R2 multipart upload. R2 wants every part but the last to be the same size, at least 5 MiB, and allows up to 10,000 parts ([source](https://developers.cloudflare.com/r2/objects/multipart-objects/)). The local host would append the parts to a temporary file. The server would hash the parts in order as they arrive, keeping the hasher's state between requests. This is not built yet; today one `PUT` takes a whole blob.

## The Deploy to Cloudflare button

These answers come from Cloudflare's documentation as of November 2026.

**(a) A Worker in a monorepo subdirectory.** The button takes `https://deploy.workers.cloudflare.com/?url=<repository URL>`, and the URL may point at a subdirectory (`.../tree/main/apps/cloudflare`). But Cloudflare "treats this subdirectory as the root of the new repository". It also says "your application must be fully isolated within that subdirectory, including any dependencies", and "does not fully support monorepos" ([deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)). This Worker depends on `packages/core`, `packages/protocol` and `packages/server` through `workspace:*`, and its assets come from `packages/web/dist`. **So a button pointed at `apps/cloudflare` fails.** The documentation never mentions Bun workspaces. The installer is chosen by the lockfile ("The lockfile in your repository still determines which package manager installs your dependencies"). Bun 1.4.4 is the default version, and `packageManager` or `BUN_VERSION` can pin another ([build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)).

What would have to change for the button to work, keeping the monorepo: point it at the repository root, `https://deploy.workers.cloudflare.com/?url=https://github.com/<owner>/showby`, and give the root what the button looks for there:

1. Move `wrangler.jsonc` to the root, with `"main": "apps/cloudflare/src/index.ts"` and `"assets.directory": "packages/web/dist"`. Keep one copy, not two, so they cannot drift.
2. In the root `package.json`, add `wrangler` as a dev dependency, a `deploy` script (`wrangler deploy`) and the `cloudflare.bindings` block from `apps/cloudflare/package.json`. Also make the root `build` script build only the page. Today it also builds the CLI binary, which a Worker deploy does not need.
3. Move `.dev.vars.example` to the root.
4. Optionally set `"packageManager": "bun@<version>"` in the root `package.json` to pin Bun.

The other choice is a separate repository that a release job fills with a bundled Worker and the built page. Its own `package.json` would then have no workspace dependencies.

**(b) The R2 bucket and the Durable Object.** The button reads the Wrangler config, provisions what it names, and binds it to the Worker "without additional setup". R2 and Durable Objects are both on the supported list. The person may rename resources on the form, and the repository should carry default names ([deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)). The Durable Object comes from the `migrations` entry (`new_sqlite_classes`), the same way as with `wrangler deploy`. When deploying from the dashboard or Git, resource ids are not written back to the repository ([automatic provisioning](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning)). So `bucket_name: "showby"` stays as the default.

**(c) Secrets and descriptions.** Secrets are read from `.dev.vars.example` (or `.env.example`) in dotenv format, and the form asks for each one. `cloudflare.bindings.<NAME>.description` in `package.json` is shown on the form beside that binding, to say why it is needed or how to set it. It accepts inline Markdown ([deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)). Here, `.dev.vars.example` lists only `SHOWBY_PERSON_TOKEN`, with a placeholder the server refuses. The description says to generate it with `openssl rand -base64 32`. A person who skips it gets a copy that refuses everything.

**(d) Request body limits.** See [Uploading large takes](#uploading-large-takes): 100 MB on Free and Pro, 200 MB on Business, up to 5 GB on Enterprise. They are set by the zone's plan ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/#request-limits)). Large takes should go up in parts.

**(e) Other ways the button fails:**

- The repository must be public, on github.com or gitlab.com. Self-hosted instances are not supported.
- Only Workers are supported, not Pages ([deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)).
- Without a `deploy` script, the button runs `npx wrangler deploy`, and without a `build` script it builds nothing. Wrangler refuses to deploy when the assets directory is missing, so the `build` script must produce `packages/web/dist`.
- The build machine uses the Wrangler version in `package.json` ([builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)), so `wrangler` must be a dependency of the package the button deploys.

## Development

```sh
bun run --filter @showby/cloudflare check    # tsc, with the Workers types
bun test apps/cloudflare                     # the SQLite and R2 adapters
bun run --filter @showby/cloudflare types    # after changing wrangler.jsonc
bun run --filter @showby/cloudflare dev      # wrangler dev, needs .dev.vars and a built page
```
