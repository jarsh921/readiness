import { describe, it, expect } from "vitest";
import { DISMISS_CHECKBOX_LINE, dismissCheckboxWasJustChecked } from "./dismissCheckbox.js";

const CHECKED_LINE = DISMISS_CHECKBOX_LINE.replace("- [ ]", "- [x]");

function comment(...lines: string[]): string {
  return lines.join("\n");
}

describe("dismissCheckboxWasJustChecked", () => {
  it("is true when the box transitions from unchecked to checked", () => {
    const oldBody = comment("**AI-fix question** — `x`", "", "some reason", "", DISMISS_CHECKBOX_LINE);
    const newBody = comment("**AI-fix question** — `x`", "", "some reason", "", CHECKED_LINE);
    expect(dismissCheckboxWasJustChecked(oldBody, newBody)).toBe(true);
  });

  it("is false when the box was already checked in the old body", () => {
    expect(dismissCheckboxWasJustChecked(CHECKED_LINE, CHECKED_LINE)).toBe(false);
  });

  it("is false when the box goes from checked back to unchecked", () => {
    expect(dismissCheckboxWasJustChecked(CHECKED_LINE, DISMISS_CHECKBOX_LINE)).toBe(false);
  });

  it("is false when there's no previous body at all (not an edit)", () => {
    expect(dismissCheckboxWasJustChecked(undefined, CHECKED_LINE)).toBe(false);
  });

  it("is false when the checkbox line isn't present in one of the bodies", () => {
    expect(dismissCheckboxWasJustChecked("some unrelated comment", CHECKED_LINE)).toBe(false);
    expect(dismissCheckboxWasJustChecked(DISMISS_CHECKBOX_LINE, "some unrelated edit")).toBe(false);
  });

  it("ignores an edit to unrelated text elsewhere in the comment", () => {
    const oldBody = comment("original reason text", CHECKED_LINE);
    const newBody = comment("edited reason text", CHECKED_LINE);
    expect(dismissCheckboxWasJustChecked(oldBody, newBody)).toBe(false);
  });
});
