# Showby on Cloudflare

This runs Showby in your own Cloudflare account. Your machines then need only the `showby` command line.

## What gets created

- **A Worker called `showby`.** It takes every request. The page's own files, and files a device was just told it may read, it sends from near the reader; the rest it hands to the queue.
- **One Durable Object, `Queue`, with SQLite storage.** There is a single instance, and it holds the whole record: asks, answers, the feed, tokens, settings, themes and plugins. It also holds the live WebSockets the page listens on. They hibernate between messages. A visible page reports that it is open every 30 seconds. Hidden pages send no heartbeats.
- **An R2 bucket called `showby`.** It holds the bytes of takes and plugins, stored by SHA-256.
- **The page's files,** uploaded as the Worker's static assets from `packages/web/dist`.

The Wrangler config is `wrangler.jsonc` at the repository root, not in this folder, because the Deploy to Cloudflare button and Workers Builds build from the root (see [below](#the-deploy-to-cloudflare-button)). This folder holds the Worker's source, its tests and its generated types.

- **One secret, `SHOWBY_PERSON_TOKEN`.** Until it is set to a real secret, the copy refuses everything, the page included.
- **One optional setting, `SHOWBY_PUSH_CONTACT`,** for notifications; see [below](#notifications).
- **One more optional setting, `SHOWBY_ORIGIN`,** the address the page is opened at. Set it if you use a custom domain or more than one address: sign-in links then name it, and passkeys work only there. Without it, Showby uses the request's `Host`, which on Cloudflare is the address you opened.

Plugins are files in R2, served from `/plugins/<id>/`, the same as on your own machine.

## Deploy by hand

You need a Cloudflare account (the free plan works), [Bun](https://bun.sh) and Node.js. Run these from the repository root:

```sh
bun install
node_modules/.bin/wrangler login
bun run build     # builds the page into packages/web/dist
bun run deploy    # wrangler deploy
```

Wrangler creates the R2 bucket and the Durable Object on the first deploy. It prints your address, such as `https://showby.<your-subdomain>.workers.dev`. To use your own domain instead, see [custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).

## Set the token

The person token acts as you. It is a random secret of at least 24 characters. Showby refuses anything shorter, and anything containing `change-me` or `replace`.

```sh
openssl rand -base64 32     # keep this somewhere safe
node_modules/.bin/wrangler secret put SHOWBY_PERSON_TOKEN
```

A new secret takes effect at once, with no redeploy. To change it, run `secret put` again; the old token then stops working, and every device signed in with it, or paired or given a passkey from one, is signed out. Make tokens for agents with `showby token new`, so that agents never hold the person token.

For `wrangler dev`, copy `.dev.vars.example` at the repository root to `.dev.vars` beside it and put a real secret in it.

## Point the command line at it

```sh
showby login https://showby.<your-subdomain>.workers.dev --token <person token>
showby token new my-agent --scope ask --scope watch --project my-game   # give this one to an agent
```

`ask` lets the agent ask, read its answers and withdraw, and `--project` keeps it to that project (`*` matches any run, and `--lane` narrows it to some lanes within the project). `watch` adds `showby status` and lets its waker clear wakes for withdrawn or replaced asks, but it can read every project's asks; to keep projects apart, give `--scope ask` only. On another machine, an agent needs only `showby login <url> --token <agent token>`, or `SHOWBY_URL` and `SHOWBY_TOKEN` in its environment. To answer, sign in on the page. Paste the person token once, on your computer. For every other device, run `showby signin` and scan its picture, type its short code, or open its link; or use Settings → Devices on a signed-in device. A passkey added there then signs you in with a fingerprint, a face or the device's PIN. `showby devices` lists the signed-in devices, and `showby devices revoke <id>` signs one out from elsewhere, with every device and passkey that came from it, and says how many.

## Notifications

A workers.dev address is HTTPS, so phones and browsers can turn notifications on from Settings with nothing more to set up. The Durable Object sends them itself and uses its alarm for anything that waits, such as the end of the gap between two notifications.

Push services are told whom to contact about a sender. By default that is the copy's own address. To give them a way to reach you instead, set `SHOWBY_PUSH_CONTACT` to a `mailto:` or `https:` URL:

```sh
node_modules/.bin/wrangler secret put SHOWBY_PUSH_CONTACT
```

It is not a secret, but a secret is the simplest way to set it without changing `wrangler.jsonc`. For `wrangler dev`, put it in `.dev.vars`.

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

One person's queue fits well inside this. Watch one thing: **duration.** The object is billed for wall-clock time while it has a request open, at 128 MB, so a client that long-polls `inbox` or `events` around the clock keeps it awake all day: 86,400 s × 0.125 GB = 10,800 GB-s, about 83% of the 13,000 free GB-s a day. Requests open at the same time share that time rather than adding to it, so a second long-poller costs little more, but anything else that keeps the object awake comes out of the remaining 17%. An idle WebSocket at `/api/live` uses the hibernation API and costs no duration, so a waker on Cloudflare should listen there and call `inbox` when the sequence number moves ([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)).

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

So the client never sends a large take in one request. A file over 32 MiB goes up in parts of 32 MiB, each stored under its own SHA-256 with `PUT /api/blobs/<sha256>?part`, and then `POST /api/blobs/<sha256>/join` streams the parts together into one blob, checks the whole against its SHA-256 and registers it. The server keeps no upload state between requests, so an interrupted upload resumes by sending only the parts it lacks. No request comes near the 100 MB limit, whatever the take's size.

## The Deploy to Cloudflare button

The button points at the repository root:

```
https://deploy.workers.cloudflare.com/?url=https://github.com/tyrannyme/showby
```

It cannot point at `apps/cloudflare`. Cloudflare "treats this subdirectory as the root of the new repository", and the app "must be fully isolated within that subdirectory, including any dependencies" ([deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)). This Worker depends on `packages/core`, `packages/protocol` and `packages/server` through `workspace:*`, and its page comes from `packages/web`. So everything the button and Workers Builds read lives at the root:

| At the root                              | What reads it, and why                                                                                                                                                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wrangler.jsonc`                         | The button reads it to provision the R2 bucket and the Durable Object; `wrangler deploy` reads it. `main` points at `apps/cloudflare/src/index.ts`, `assets.directory` at `packages/web/dist`.                                                                                        |
| `package.json` `build` script            | Pre-filled as the build command. It builds only the page. "If no `build` script is specified, Cloudflare will leave this field blank."                                                                                                                                                |
| `package.json` `deploy` script           | Pre-filled as the deploy command: `wrangler deploy`. Without it the button uses `npx wrangler deploy`.                                                                                                                                                                                |
| `package.json` `cloudflare.bindings`     | The description shown beside `SHOWBY_PERSON_TOKEN` on the form.                                                                                                                                                                                                                       |
| `package.json` `wrangler` dev dependency | "Workers Builds will use the Wrangler version set in your `package.json`" ([builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)).                                                                                                            |
| `.dev.vars.example`                      | The button asks for each secret listed there. It lists only `SHOWBY_PERSON_TOKEN`, with a placeholder the server refuses, so a person who skips it gets a copy that refuses everything.                                                                                               |
| `bun.lock`                               | "The lockfile in your repository still determines which package manager installs your dependencies" ([build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)). Bun 1.4.4 is the default; `packageManager` in `package.json` or `BUN_VERSION` pins another. |

The binary build is `bun run build:binary`, which builds the page and then the `showby` binary for the machine it runs on.

What the documentation confirms, as of November 2026:

- The button reads the Wrangler config and provisions R2 buckets and Durable Objects, which are both supported; the person may rename them on the form. It detects `build` and `deploy` scripts in `package.json` and pre-fills the commands, which the person can edit. Secrets come from `.dev.vars.example` or `.env.example` ([deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)).
- Resource ids are not written back to the repository when deploying from the dashboard or Git, so `bucket_name: "showby"` stays the default ([automatic provisioning](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning)).
- Dependencies are installed automatically before the build, unless `SKIP_DEPENDENCY_INSTALL` is set ([build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)). The root directory "defines where the build command will be run" ([builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)); the button leaves it at the top of the repository.

What it does not say, and so is untested until the button can be pressed:

- The exact install command. It names no command for Bun and does not mention workspaces or `--frozen-lockfile`. We expect `bun install` at the root, which installs every workspace. A fresh copy of the repository with no `node_modules` passes `bun install --frozen-lockfile`, `bun run build` and `wrangler deploy --dry-run`.
- Which lockfile names it recognises. It does not mention `bun.lock` by name.

Other ways the button fails:

- "Repositories must be public in order for others to successfully use your Deploy to Cloudflare button." Only github.com and gitlab.com, and only Workers, not Pages ([deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)).
- Wrangler refuses to deploy when the assets directory is missing, so the build command must stay `bun run build`.
- Request bodies are limited by the zone's plan; see [Uploading large takes](#uploading-large-takes).

## Development

```sh
bun run --filter @showby/cloudflare check    # bun check, with the Workers types
bun test apps/cloudflare                     # the SQLite and R2 adapters
bun run --filter @showby/cloudflare types    # after changing the root wrangler.jsonc
bun run --filter @showby/cloudflare dev      # wrangler dev, needs the root .dev.vars and a built page
```

`types` reads the secret names from `.dev.vars.example`, not your `.dev.vars`, so the generated file is the same on every machine.
