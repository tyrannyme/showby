# notify

An outside program (X4). It follows Showby's feed and posts a short message to a webhook when an ask enters the queue: when it is created open, or when a reviewer releases it. It uses only `fetch`, so it runs on Bun as it is and ports to any language that speaks HTTP.

```sh
showby token new notify --scope watch          # prints the token once
SHOWBY_URL=https://showby.example.com SHOWBY_TOKEN=sby_... \
NOTIFY_WEBHOOK=https://hooks.slack.com/services/... \
bun plugins/examples/notify/notify.ts
```

On the person's own machine no token is needed. The webhook receives `{ "text": "...", "content": "..." }`, which Slack, Discord and most chat hooks accept. Set `NOTIFY_AFTER=<seq>` to start from an earlier event instead of from now.

## The pattern

Every outside program is the same loop:

```ts
let after = undefined;
for (;;) {
  const { events, next } = await call("events", { after, wait: 50 }); // holds up to 50 s for news
  for (const event of events) await act(event); // call any operation you have the scope for
  after = next;
}
```

`POST /api/events` with `wait` holds the request open until something happens, so the loop costs nothing while the queue is quiet. Keep `after` on disk if the program must not miss events across restarts.

### A check

A check looks at asks from chosen lanes before the person does. Hold those lanes in the settings (`heldLanes`), give the program a token with `watch` and `review`, and on `ask.held`:

```ts
if (event.type === "ask.held") {
  const { ask } = await call("getAsk", { id: event.askId });
  const tooBig = ask.files.some((f) => f.size > 200_000_000);
  if (tooBig)
    await call("return", { id: ask.id, reason: "A file is over 200 MB; send a smaller encode." });
  else await call("release", { id: ask.id });
}
```

The return reaches the lane like an answer does, so the agent reads the reason and tries again.

### A custom waker

The built-in waker runs a command on the agent's machine when an answer arrives. To wake an agent some other way (a message to a bot, a job in a CI system), follow the lane's inbox with a token that has `ask` for that lane:

```ts
for (;;) {
  const { letters } = await call("inbox", { lane: "site/main", wait: 50 });
  for (const letter of letters) await startAgent(letter); // your way of waking it
}
```

Do not `ack` the letters: the woken agent acks them when it reads its answers, so nothing is lost if the wake fails.
