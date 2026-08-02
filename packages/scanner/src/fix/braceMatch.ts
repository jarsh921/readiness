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

/**
 * Like findObjectLiteralAfter, but also handles ONE level of function-call
 * wrapping — the common `export default withSentryConfig(nextConfig, {...})`
 * / `withBundleAnalyzer({...})` pattern. If the wrapper's first argument is
 * an inline object literal, targets that directly; if it's a bare
 * identifier, resolves it to that identifier's own `const X = {...}`
 * declaration earlier in the file. Does not chase nested wrapper calls
 * (`withA(withB(x))`) — returns undefined for anything beyond one level,
 * same "can't safely edit this, skip" contract as findObjectLiteralAfter.
 */
export function resolveConfigObjectLiteral(text: string, fromIndex: number): ObjectLiteralSpan | undefined {
  const i = skipWhitespaceAndComments(text, fromIndex);
  if (text[i] === "{") return findObjectLiteralAfter(text, i);

  const callMatch = /^[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.exec(text.slice(i));
  if (!callMatch) return undefined;

  const argStart = skipWhitespaceAndComments(text, i + callMatch[0].length);
  if (text[argStart] === "{") return findObjectLiteralAfter(text, argStart);

  const identMatch = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(text.slice(argStart));
  if (!identMatch) return undefined;

  return findDeclaredObjectLiteral(text, identMatch[0], fromIndex);
}

function findDeclaredObjectLiteral(text: string, identifier: string, beforeIndex: number): ObjectLiteralSpan | undefined {
  const declPattern = new RegExp(`\\bconst\\s+${identifier}\\b[^=]*=`, "g");
  const searchSpace = text.slice(0, beforeIndex);
  let match: RegExpExecArray | null;
  let lastSpan: ObjectLiteralSpan | undefined;

  while ((match = declPattern.exec(searchSpace))) {
    const span = findObjectLiteralAfter(text, match.index + match[0].length);
    if (span) lastSpan = span; // closest-before-use wins over any earlier shadowed declaration
  }

  return lastSpan;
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
