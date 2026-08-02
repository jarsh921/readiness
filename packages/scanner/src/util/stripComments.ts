/**
 * A comment merely mentioning what's being searched for (a "TODO: add
 * @ControllerAdvice" note, or a "no AbortController here" explanation)
 * would otherwise cause a false negative/positive — the check would think
 * it's handled when it isn't, or think a marker is nearby when it's just
 * prose. Strips comments while tracking string-literal state so a match
 * target inside a string constant doesn't get mangled either.
 *
 * Preserves line structure (a `\n` inside a stripped comment is still
 * emitted) so callers that report line numbers from the stripped output
 * stay accurate — including for multi-line block comments, a real gap in
 * a naive version of this that only preserves newlines outside comments.
 */
export function stripCStyleComments(source: string): string {
  let out = "";
  let state: "code" | "string" | "char" | "template" | "lineComment" | "blockComment" = "code";

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];

    if (state === "lineComment") {
      if (ch === "\n") {
        state = "code";
        out += ch;
      }
      continue;
    }
    if (state === "blockComment") {
      if (ch === "\n") out += ch;
      if (ch === "*" && next === "/") {
        state = "code";
        i++;
      }
      continue;
    }
    if (state === "string" || state === "char" || state === "template") {
      out += ch;
      if (ch === "\\") {
        out += source[i + 1] ?? "";
        i++;
        continue;
      }
      if (
        (state === "string" && ch === '"') ||
        (state === "char" && ch === "'") ||
        (state === "template" && ch === "`")
      ) {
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
    if (ch === '"') {
      state = "string";
      out += ch;
      continue;
    }
    if (ch === "'") {
      state = "char";
      out += ch;
      continue;
    }
    if (ch === "`") {
      state = "template";
      out += ch;
      continue;
    }
    out += ch;
  }

  return out;
}

/** Same idea for Python: `#` line comments, single/double-quoted strings. */
export function stripPythonComments(source: string): string {
  let out = "";
  let state: "code" | "string" | "char" | "lineComment" = "code";

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];

    if (state === "lineComment") {
      if (ch === "\n") {
        state = "code";
        out += ch;
      }
      continue;
    }
    if (state === "string" || state === "char") {
      out += ch;
      if (ch === "\\") {
        out += source[i + 1] ?? "";
        i++;
        continue;
      }
      if ((state === "string" && ch === '"') || (state === "char" && ch === "'")) state = "code";
      continue;
    }

    // state === "code"
    if (ch === "#") {
      state = "lineComment";
      continue;
    }
    if (ch === '"') {
      state = "string";
      out += ch;
      continue;
    }
    if (ch === "'") {
      state = "char";
      out += ch;
      continue;
    }
    out += ch;
  }

  return out;
}
