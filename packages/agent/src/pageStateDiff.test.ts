import { describe, expect, it } from "vitest";
import type { PageElement } from "./pageState.js";
import { diffNewElements } from "./pageStateDiff.js";

function el(ref: number, role: string, name: string): PageElement {
  return { ref, role, name };
}

describe("diffNewElements", () => {
  it("returns nothing (not everything) when there's no previous state — the first check of a flow has nothing to compare against", () => {
    const current = [el(0, "button", "Scan")];
    expect(diffNewElements(undefined, current)).toEqual([]);
  });

  it("returns nothing new when nothing changed, even though refs are renumbered", () => {
    const previous = [el(0, "link", "Scan your app"), el(1, "button", "Scan")];
    const current = [el(0, "link", "Scan your app"), el(1, "button", "Scan")]; // same role/name, could easily have different refs in reality
    expect(diffNewElements(previous, current)).toEqual([]);
  });

  it("flags a genuinely new element that appeared after an action", () => {
    const previous = [el(0, "button", "Scan")];
    const current = [el(0, "button", "Scan"), el(1, "status", "Readiness score: 56%, needs work")];
    expect(diffNewElements(previous, current)).toEqual([el(1, "status", "Readiness score: 56%, needs work")]);
  });

  it("does not flag an element that already existed before, even if its ref number changed", () => {
    // Simulates a real getState() call: the same status element persists
    // across steps, but its assigned ref can differ each time since refs
    // are reassigned fresh every call.
    const previous = [el(2, "status", "Readiness score: 61%, needs work")];
    const current = [el(9, "status", "Readiness score: 61%, needs work")];
    expect(diffNewElements(previous, current)).toEqual([]);
  });

  it("uses multiset matching — an extra duplicate instance is flagged new, but not every instance of that role/name", () => {
    const previous = [el(0, "button", "Confirmed — no change needed")];
    const current = [el(0, "button", "Confirmed — no change needed"), el(1, "button", "Confirmed — no change needed")];
    expect(diffNewElements(previous, current)).toEqual([el(1, "button", "Confirmed — no change needed")]);
  });

  it("flags a removed-then-different element correctly (role changes, name stays the same)", () => {
    const previous = [el(0, "textbox", "https://my-app.vercel.app")];
    const current = [el(0, "status", "https://my-app.vercel.app")]; // same text, different role — not a real match
    expect(diffNewElements(previous, current)).toEqual([el(0, "status", "https://my-app.vercel.app")]);
  });
});
