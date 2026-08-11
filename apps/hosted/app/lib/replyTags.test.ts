import { describe, it, expect } from "vitest";
import { parseTaggedReplies } from "./replyTags.js";

describe("parseTaggedReplies", () => {
  it("returns [] for a plain reply with no question number", () => {
    expect(parseTaggedReplies("It's Prisma.", new Set([1]))).toEqual([]);
  });

  it("parses a single tagged answer", () => {
    expect(parseTaggedReplies("2: it's declared in apps/api/package.json", new Set([1, 2, 3]))).toEqual([
      { questionNumber: 2, text: "it's declared in apps/api/package.json" },
    ]);
  });

  it("accepts #N, [N], and N) tag styles, not just N:", () => {
    expect(parseTaggedReplies("#2: answer a", new Set([1, 2]))).toEqual([{ questionNumber: 2, text: "answer a" }]);
    expect(parseTaggedReplies("[2] answer b", new Set([1, 2]))).toEqual([{ questionNumber: 2, text: "answer b" }]);
    expect(parseTaggedReplies("2) answer c", new Set([1, 2]))).toEqual([{ questionNumber: 2, text: "answer c" }]);
    expect(parseTaggedReplies("2. answer d", new Set([1, 2]))).toEqual([{ questionNumber: 2, text: "answer d" }]);
  });

  it("accepts a space-separated dash and a bare number-plus-space, not just tight punctuation", () => {
    // Found live: real replies typed as "2 - answer" or "4 answer" (no
    // colon at all) were rejected by an earlier, stricter version of this
    // pattern and fell through to the ambiguous-reply clarification instead
    // of matching.
    expect(parseTaggedReplies("2 - answer with a spaced dash", new Set([1, 2]))).toEqual([{ questionNumber: 2, text: "answer with a spaced dash" }]);
    expect(parseTaggedReplies("4 answer with no punctuation at all", new Set([1, 2, 3, 4]))).toEqual([
      { questionNumber: 4, text: "answer with no punctuation at all" },
    ]);
  });

  it("splits a single comment answering multiple questions, in any order", () => {
    const reply = ["3: bump rollup to ^4.x", "1: yes, vitest 3.x is fine, no 2.x-only APIs are used"].join("\n");

    expect(parseTaggedReplies(reply, new Set([1, 2, 3]))).toEqual([
      { questionNumber: 3, text: "bump rollup to ^4.x" },
      { questionNumber: 1, text: "yes, vitest 3.x is fine, no 2.x-only APIs are used" },
    ]);
  });

  it("appends multi-line answer text to the most recent tag until the next tag", () => {
    const reply = ["1: it's declared in", "apps/api/package.json,", "please bump to ^4.17.21", "2: leave this one alone for now"].join("\n");

    expect(parseTaggedReplies(reply, new Set([1, 2]))).toEqual([
      { questionNumber: 1, text: "it's declared in\napps/api/package.json,\nplease bump to ^4.17.21" },
      { questionNumber: 2, text: "leave this one alone for now" },
    ]);
  });

  it("ignores a tag number that isn't currently a valid/open question — including one that just happens to lead an ordinary sentence", () => {
    // Accepted trade-off for supporting bare "N answer" (see above): an
    // ordinary sentence that starts with a number DOES now parse as a tag
    // structurally, but it's harmless unless that number also happens to be
    // a currently-open question — this case (no open question 9) is the
    // common one and stays correctly unmatched.
    expect(parseTaggedReplies("9 packages need updating, can you handle all of them?", new Set([1, 2, 3]))).toEqual([]);
    expect(parseTaggedReplies("9: this isn't a real question", new Set([1, 2, 3]))).toEqual([]);
  });

  it("never splits a number glued directly onto following text with no separator", () => {
    expect(parseTaggedReplies("42answer", new Set([1, 2, 4, 42]))).toEqual([]);
  });

  it("drops a tag with no text at all", () => {
    expect(parseTaggedReplies("1:", new Set([1, 2]))).toEqual([]);
  });
});
