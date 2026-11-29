// Looking at and acting on asks: status, show, withdraw, held, release, return.
import { id, parse } from "../args.ts";
import { resolveLane } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { askRow, askState, formatAsk } from "../print.ts";
import { connect } from "../session.ts";

export async function status(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("status", argv, { lane: { type: "string" }, json: { type: "boolean" } });
  const lane = resolveLane(ctx, values.lane);
  const { client } = await connect(ctx);
  const { asks } = await client.listAsks({ lane, limit: 200 });
  const waiting = asks
    .filter((ask) => ask.state === "open" || ask.state === "held")
    .toSorted((a, b) => a.id - b.id);
  if (values.json) {
    json(ctx.stdout, { lane, asks: waiting });
    return EXIT.done;
  }
  if (waiting.length === 0) {
    line(ctx.stdout, `no unanswered asks in lane ${lane}`);
    return EXIT.done;
  }
  line(ctx.stdout, `lane ${lane}: ${waiting.length} unanswered`);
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
  line(ctx.stdout, `withdrew ask ${ask.id}; ${askState(ask)}`);
  return EXIT.done;
}

export async function held(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("held", argv, { json: { type: "boolean" } });
  const { client } = await connect(ctx);
  const { asks } = await client.held();
  if (values.json) json(ctx.stdout, { asks });
  else if (asks.length === 0) line(ctx.stdout, "nothing is held for a second look");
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
  line(ctx.stdout, `returned ask ${ask.id} to lane ${ask.lane}`);
  return EXIT.done;
}
