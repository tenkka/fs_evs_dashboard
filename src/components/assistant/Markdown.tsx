"use client";

import type { ReactNode } from "react";
import Link from "next/link";

// A deliberately small markdown renderer — not a general-purpose parser — scoped to exactly
// what the assistant's system prompt asks it to produce: "##"-style headers, **bold**, "-"
// bullet lists, GFM pipe tables, and in-app page links written as "[Label](/path)" (see the
// route's Pages list), which render as buttons instead of leaving raw brackets in the bubble.
const INLINE_PATTERN = /\*\*([^*]+)\*\*|\[([^\]]+)\]\((\/[\w-]*(?:\/[\w-]*)*)\)/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  const pattern = new RegExp(INLINE_PATTERN);
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    if (match[1] !== undefined) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${key++}`} className="font-semibold">
          {match[1]}
        </strong>
      );
    } else {
      nodes.push(
        <Link
          key={`${keyPrefix}-l-${key++}`}
          href={match[3]}
          className="mx-0.5 inline-flex items-center rounded-full bg-series-2 px-3 py-1 text-xs font-medium text-white align-middle hover:opacity-90"
        >
          {match[2]}
        </Link>
      );
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function parseTableRow(line: string): string[] {
  const cells = line.split("|").map((c) => c.trim());
  if (cells.length && cells[0] === "") cells.shift();
  if (cells.length && cells[cells.length - 1] === "") cells.pop();
  return cells;
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  return /^\|?[:\-\s|]+\|?$/.test(t) && t.includes("-");
}

function renderAssistantContent(content: string): ReactNode {
  const lines = content.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      i++;
      continue;
    }

    const headerMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headerMatch) {
      const level = headerMatch[1].length;
      const text = headerMatch[2];
      const key = `h-${blockKey++}`;
      blocks.push(
        level === 1 ? (
          <h3 key={key} className="mt-2 mb-1 text-[0.95rem] font-semibold text-text-primary first:mt-0">
            {renderInline(text, key)}
          </h3>
        ) : level === 2 ? (
          <h4 key={key} className="mt-2 mb-1 text-sm font-semibold text-text-primary first:mt-0">
            {renderInline(text, key)}
          </h4>
        ) : (
          <h5 key={key} className="mt-2 mb-1 text-sm font-medium text-text-primary first:mt-0">
            {renderInline(text, key)}
          </h5>
        )
      );
      i++;
      continue;
    }

    if (line.trim().startsWith("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = parseTableRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        bodyRows.push(parseTableRow(lines[i]));
        i++;
      }
      const key = `t-${blockKey++}`;
      blocks.push(
        <div key={key} className="my-2 overflow-x-auto">
          <table className="min-w-full border-collapse text-xs">
            <thead>
              <tr>
                {headerCells.map((c, ci) => (
                  <th key={ci} className="border-b border-border-hairline px-2 py-1 text-left font-medium text-text-primary">
                    {renderInline(c, `${key}-h${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((c, ci) => (
                    <td key={ci} className="border-b border-border-hairline/60 px-2 py-1 align-top text-text-secondary">
                      {renderInline(c, `${key}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (/^[-*]\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ""));
        i++;
      }
      const key = `ul-${blockKey++}`;
      blocks.push(
        <ul key={key} className="my-1 list-disc space-y-0.5 pl-4">
          {items.map((it, ii) => (
            <li key={ii}>{renderInline(it, `${key}-${ii}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith("|") &&
      !/^[-*]\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    const key = `p-${blockKey++}`;
    blocks.push(
      <p key={key} className="whitespace-pre-wrap">
        {renderInline(paraLines.join("\n"), key)}
      </p>
    );
  }

  return <>{blocks}</>;
}

export function Markdown({ text }: { text: string }) {
  return renderAssistantContent(text);
}
