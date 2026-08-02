import { describe, expect, it } from "vitest";
import { toFindings } from "./toFindings.js";
import type { FlowResult, PlannedFlow } from "./types.js";

function flow(overrides: Partial<PlannedFlow> = {}): PlannedFlow {
  return {
    name: "Sign up",
    description: "A new user creates an account.",
    startingPath: "/signup",
    criticality: "high",
    ...overrides,
  };
}

describe("toFindings", () => {
  it("only converts fail outcomes — pass and inconclusive produce no findings", () => {
    const results: FlowResult[] = [
      { flow: flow({ name: "Passed flow" }), outcome: "pass", reason: "worked", steps: [] },
      { flow: flow({ name: "Inconclusive flow" }), outcome: "inconclusive", reason: "hit step cap", steps: [] },
      { flow: flow({ name: "Failed flow" }), outcome: "fail", reason: "signup button did nothing", steps: [] },
    ];

    const findings = toFindings(results);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.title).toContain("Failed flow");
  });

  it("scales severity by the flow's stated criticality", () => {
    const results: FlowResult[] = [
      { flow: flow({ name: "Low", criticality: "low" }), outcome: "fail", reason: "x", steps: [] },
      { flow: flow({ name: "Medium", criticality: "medium" }), outcome: "fail", reason: "x", steps: [] },
      { flow: flow({ name: "High", criticality: "high" }), outcome: "fail", reason: "x", steps: [] },
    ];

    const [low, medium, high] = toFindings(results);

    expect(low?.severity).toBeLessThan(medium!.severity);
    expect(medium?.severity).toBeLessThan(high!.severity);
  });

  it("emits functional-domain findings with no auto-fix available", () => {
    const [finding] = toFindings([{ flow: flow(), outcome: "fail", reason: "broke at step 3", steps: [] }]);

    expect(finding?.domain).toBe("functional");
    expect(finding?.remediation.fixAvailable).toBe(false);
    expect(finding?.detail).toContain("broke at step 3");
  });
});
