import { useMemo } from "react";
import { cn } from "cn";
import { WebLink } from "@/components/linked";
import { type Block, type Inline, parse } from "../../../../plugins/markdown/parse.js";

/**
 * An ask's note, written in Markdown. It is a few lines beside a question, so a heading is only a
 * bold line, a line break stays a line break, and a picture is a link. HTML in it stays text.
 */
export function Note({ text, className }: { text: string; className?: string }) {
  const blocks = useMemo(() => parse(text), [text]);
  return (
    <div className={cn("flex flex-col gap-[0.6em] break-words text-dim", className)}>
      <Blocks blocks={blocks} />
    </div>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return blocks.map((block, index) => <BlockView key={index} block={block} />);
}

function BlockView({ block }: { block: Block }) {
  switch (block.type) {
    case "heading":
      return (
        <p className="font-medium text-foreground">
          <Inlines nodes={block.children} />
        </p>
      );
    case "paragraph":
      return (
        <p className="whitespace-pre-line">
          <Inlines nodes={block.children} />
        </p>
      );
    case "code":
      return (
        <pre className="overflow-x-auto rounded-sm bg-foreground/8 px-2.5 py-2 font-mono text-[0.9em]">
          {block.text}
        </pre>
      );
    case "quote":
      return (
        <blockquote className="flex flex-col gap-[0.6em] border-l-2 border-line pl-3">
          <Blocks blocks={block.children} />
        </blockquote>
      );
    case "rule":
      return <hr className="border-line" />;
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List
          start={block.ordered ? block.start : undefined}
          className={cn(
            "flex flex-col gap-[0.3em] pl-[1.5em]",
            block.ordered ? "list-decimal" : "list-disc",
          )}
        >
          {block.items.map((item, index) => (
            <li key={index}>
              <div className="flex flex-col gap-[0.3em]">
                <Blocks blocks={item} />
              </div>
            </li>
          ))}
        </List>
      );
    }
    case "table":
      return (
        <div className="overflow-x-auto">
          <table className="border-collapse">
            <thead>
              <Row cells={block.head} align={block.align} head />
            </thead>
            <tbody>
              {block.rows.map((cells, index) => (
                <Row key={index} cells={cells} align={block.align} />
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

type Table = Extract<Block, { type: "table" }>;

function Row({ cells, align, head }: { cells: Inline[][]; align: Table["align"]; head?: boolean }) {
  const Cell = head ? "th" : "td";
  return (
    <tr>
      {cells.map((cell, index) => (
        <Cell
          key={index}
          style={{ textAlign: align[index] ?? "left" }}
          className={cn("border border-line px-2 py-1", head && "font-medium text-foreground")}
        >
          <Inlines nodes={cell} />
        </Cell>
      ))}
    </tr>
  );
}

function Inlines({ nodes }: { nodes: Inline[] }) {
  return nodes.map((node, index) => <InlineView key={index} node={node} />);
}

function InlineView({ node }: { node: Inline }) {
  switch (node.type) {
    case "text":
      return node.text;
    case "br":
      return <br />;
    case "code":
      return (
        <code className="rounded-xs bg-foreground/8 px-1 py-px font-mono text-[0.9em]">
          {node.text}
        </code>
      );
    case "strong":
      return (
        <strong className="font-medium text-foreground">
          <Inlines nodes={node.children} />
        </strong>
      );
    case "em":
      return (
        <em>
          <Inlines nodes={node.children} />
        </em>
      );
    case "del":
      return (
        <del>
          <Inlines nodes={node.children} />
        </del>
      );
    case "link":
      return node.href ? (
        <WebLink href={node.href}>
          <Inlines nodes={node.children} />
        </WebLink>
      ) : (
        <Inlines nodes={node.children} />
      );
  }
}
