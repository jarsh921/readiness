import { describe, it, expect } from "vitest";
import { DISMISS_CHECKBOX_LINE, dismissCheckboxTransition } from "./dismissCheckbox.js";

const CHECKED_LINE = DISMISS_CHECKBOX_LINE.replace("- [ ]", "- [x]");

function comment(...lines: string[]): string {
  return lines.join("\n");
}

describe("dismissCheckboxTransition", () => {
  it("is \"checked\" when the box transitions from unchecked to checked", () => {
    const oldBody = comment("**AI-fix question** — `x`", "", "some reason", "", DISMISS_CHECKBOX_LINE);
    const newBody = comment("**AI-fix question** — `x`", "", "some reason", "", CHECKED_LINE);
    expect(dismissCheckboxTransition(oldBody, newBody)).toBe("checked");
  });

  it("is \"unchecked\" when the box transitions from checked back to unchecked", () => {
    expect(dismissCheckboxTransition(CHECKED_LINE, DISMISS_CHECKBOX_LINE)).toBe("unchecked");
  });

  it("is \"none\" when the box was already checked in the old body", () => {
    expect(dismissCheckboxTransition(CHECKED_LINE, CHECKED_LINE)).toBe("none");
  });

  it("is \"none\" when the box was already unchecked in the old body", () => {
    expect(dismissCheckboxTransition(DISMISS_CHECKBOX_LINE, DISMISS_CHECKBOX_LINE)).toBe("none");
  });

  it("is \"none\" when there's no previous body at all (not an edit)", () => {
    expect(dismissCheckboxTransition(undefined, CHECKED_LINE)).toBe("none");
  });

  it("is \"none\" when the checkbox line isn't present in one of the bodies", () => {
    expect(dismissCheckboxTransition("some unrelated comment", CHECKED_LINE)).toBe("none");
    expect(dismissCheckboxTransition(DISMISS_CHECKBOX_LINE, "some unrelated edit")).toBe("none");
  });

  it("ignores an edit to unrelated text elsewhere in the comment", () => {
    const oldBody = comment("original reason text", CHECKED_LINE);
    const newBody = comment("edited reason text", CHECKED_LINE);
    expect(dismissCheckboxTransition(oldBody, newBody)).toBe("none");
  });
});
