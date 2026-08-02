/**
 * Small string-scanning brace matcher used instead of a full parser for the
 * next.config.js/.mjs fix. It tracks string/template/comment state so `{`/`}`
 * inside a string literal (e.g. a CSP header value) don't throw off the
 * count — a plain regex or naive counter would get this wrong.
 */
export interface ObjectLiteralSpan {
  openIndex: number;
  closeIndex: number;
}

/**
 * Finds the first top-level object literal `{ ... }` starting at or after
 * fromIndex, skipping whitespace/comments. Returns undefined if the next
 * meaningful token isn't `{` (e.g. the export is wrapped in a function call
 * or references an identifier) — callers should treat that as "can't safely
 * edit this, skip."
 */
export function findObjectLiteralAfter(text: string, fromIndex: number): ObjectLiteralSpan | undefined {
  let i = fromIndex;
  i = skipWhitespaceAndComments(text, i);
  if (text[i] !== "{") return undefined;

  const openIndex = i;
  let depth = 0;
  let state: "code" | "single" | "double" | "template" | "lineComment" | "blockComment" = "code";

  for (; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (state === "lineComment") {
      if (ch === "\n") state = "code";
      continue;
    }
    if (state === "blockComment") {
      if (ch === "*" && next === "/") {
        state = "code";
        i++;
      }
      continue;
    }
    if (state === "single" || state === "double" || state === "template") {
      if (ch === "\\") {
        i++; // skip escaped char
        continue;
      }
      if ((state === "single" && ch === "'") || (state === "double" && ch === '"') || (state === "template" && ch === "`")) {
        state = "code";
      }
      continue;
    }

    // state === "code"
    if (ch === "/" && next === "/") {
      state = "lineComment";
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      state = "blockComment";
      i++;
      continue;
    }
    if (ch === "'") {
      state = "single";
      continue;
    }
    if (ch === '"') {
      state = "double";
      continue;
    }
    if (ch === "`") {
      state = "template";
      continue;
    }
    if (ch === "{") {
      depth++;
      continue;
    }
    if (ch === "}") {
      depth--;
      if (depth === 0) return { openIndex, closeIndex: i };
      continue;
    }
  }

  return undefined; // unbalanced braces — malformed file, bail out
}

function skipWhitespaceAndComments(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      i = text.indexOf("\n", i);
      if (i === -1) return text.length;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    break;
  }
  return i;
}
