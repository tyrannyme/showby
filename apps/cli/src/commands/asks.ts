// Looking at and acting on asks: status, show, withdraw, held, release, return.
import { id, parse } from "../args.ts";
import { resolveWhere, where } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { askRow, askState, count, formatAsk } from "../print.ts";
import { connect, isShowbyError } from "../session.ts";

export async function status(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("status", argv, {
    project: { type: "string" },
    lane: { type: "string" },
    json: { type: "boolean" },
  });
  const at = resolveWhere(ctx, values);
  const pair = where(at);
  const { client } = await connect(ctx);
  const asks = await client.listAsks({ ...at, limit: 200 }).then(
    (result) => result.asks,
    async (error: unknown) => {
      // An ask-only token may read its answers but not list asks.
      if (!isShowbyError(error) || error.code !== "forbidden" || !/watch/.test(error.message)) {
        throw error;
      }
      const { letters } = await client.inbox(at);
      const unread =
        letters.length > 0
          ? `\n${count(letters.length, "answer")} for lane ${pair} not read yet; showby answers prints ${letters.length === 1 ? "it" : "them"}.`
          : "";
      throw new Exit(
        EXIT.refused,
        `This token may ask and read answers, but showby status also needs the "watch" scope to list asks.${unread}\nTo use showby status, ask for a token made with --scope ask --scope watch.`,
      );
    },
  );
  const waiting = asks
    .filter((ask) => ask.state === "open" || ask.state === "held")
    .toSorted((a, b) => a.id - b.id);
  if (values.json) {
    json(ctx.stdout, { ...at, asks: waiting });
    return EXIT.done;
  }
  if (waiting.length === 0) {
    line(ctx.stdout, `no unanswered asks in lane ${pair}`);
    return EXIT.done;
  }
  line(ctx.stdout, `lane ${pair} has ${count(waiting.length, "unanswered ask")}:`);
  for (const ask of waiting) line(ctx.stdout, `  ${askState(ask)}: ${ask.question}`);
  return EXIT.done;
}

export async function show(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("show", argv, { json: { type: "boolean" } });
  const askId = id("show", positionals[0]);
  const { client } = await connect(ctx);
  const detail = await client.getAsk({ id: askId });
  if (values.json) {
    json(ctx.stdout, detail);
    return EXIT.done;
  }
  line(ctx.stdout, formatAsk(detail.ask));
  if (detail.takes.length > 1) line(ctx.stdout, `  takes: ${detail.takes.join(" → ")}`);
  line(ctx.stdout, "  history:");
  for (const entry of detail.history) line(ctx.stdout, `    ${entry.at}  ${entry.type}`);
  return EXIT.done;
}

export async function withdraw(argv: string[], ctx: Context): Promise<number> {
  const { positionals } = parse("withdraw", argv, {});
  const askId = id("withdraw", positionals[0]);
  const { client } = await connect(ctx);
  const ask = await client.withdraw({ id: askId });
  line(ctx.stdout, `withdrew ask ${ask.id} from lane ${where(ask)}`);
  return EXIT.done;
}

export async function held(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("held", argv, { json: { type: "boolean" } });
  const { client } = await connect(ctx);
  const { asks } = await client.held();
  // The patterns need the watch scope; a review-only token still lists the asks.
  const heldLanes = await client.getSettings().then(
    (settings) => settings.heldLanes,
    () => undefined,
  );
  if (values.json) {
    json(ctx.stdout, { heldLanes, asks });
    return EXIT.done;
  }
  if (heldLanes) {
    line(
      ctx.stdout,
      heldLanes.length > 0
        ? `held lanes: ${heldLanes.join(", ")}`
        : 'no lanes are held; hold a project\'s lanes with: showby hold "intern/*"',
    );
  }
  if (asks.length === 0) line(ctx.stdout, "nothing is waiting for a second look");
  else for (const ask of asks) line(ctx.stdout, askRow(ask));
  return EXIT.done;
}

export async function release(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("release", argv, { question: { type: "string" } });
  const askId = id("release", positionals[0]);
  const { client } = await connect(ctx);
  const ask = await client.release({ id: askId, question: values.question });
  line(ctx.stdout, `released: ${askState(ask)}`);
  return EXIT.done;
}

export async function returnAsk(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("return", argv, { reason: { type: "string" } });
  const askId = id("return", positionals[0]);
  if (!values.reason?.trim()) {
    throw new Exit(
      EXIT.error,
      'showby return needs --reason, such as: showby return 12 --reason "Too dark"',
    );
  }
  const { client } = await connect(ctx);
  const ask = await client.return({ id: askId, reason: values.reason });
  line(ctx.stdout, `returned ask ${ask.id} to lane ${where(ask)}`);
  return EXIT.done;
}
