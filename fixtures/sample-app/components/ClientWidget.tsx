"use client";

import { STRIPE_KEY, ANTHROPIC_KEY } from "../lib/config";

// Rendering the literal value (not just Boolean(STRIPE_KEY)) is deliberate:
// a boolean coercion of a static string literal gets constant-folded away
// by the production minifier, so the key never actually reaches the
// shipped bundle. Rendering it as text forces it to survive minification,
// exercising the exposed-secrets check against a real build output.
export default function ClientWidget() {
  return (
    <div data-testid="client-widget">
      {STRIPE_KEY} {ANTHROPIC_KEY}
    </div>
  );
}
