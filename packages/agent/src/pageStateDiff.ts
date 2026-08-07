import type { PageElement } from "./pageState.js";

/**
 * Which elements in `current` weren't present in `previous` — the model's
 * only general-purpose signal for "this appeared/changed because of what I
 * just did" versus "this was already here." Matters because ref numbers are
 * reassigned fresh on every single getState() call (see pageState.ts), so
 * the model can't tell "new" from "already there" just by looking at one
 * snapshot — and a site-specific label (like our own "Example — " prefix)
 * only helps for sites that use that exact convention, which is none of
 * them except ours. This is the general fix: it works on any site, because
 * it's based on what actually changed, not on guessing which text looks
 * fake.
 *
 * Matched by (role, name) as a multiset, not by ref — refs aren't stable
 * across snapshots, so identity has to come from what the element IS, not
 * a number that gets reassigned every check. Multiset (not a plain Set)
 * because duplicates are common (e.g. several "Confirmed — no change
 * needed" buttons) and a plain Set would wrongly call every one of them
 * "not new" as soon as one instance existed before; counting occurrences
 * means only genuinely extra instances beyond what already existed get
 * flagged.
 */
export function diffNewElements(previous: PageElement[] | undefined, current: PageElement[]): PageElement[] {
  if (!previous) return []; // nothing to compare the very first check of a flow against

  const remaining = new Map<string, number>();
  for (const el of previous) {
    const key = elementKey(el);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  const newElements: PageElement[] = [];
  for (const el of current) {
    const key = elementKey(el);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      remaining.set(key, count - 1); // matched an existing instance — not new
    } else {
      newElements.push(el); // no previous instance left to match — genuinely new
    }
  }
  return newElements;
}

// NUL as a separator, not a space — role/name text could itself contain a
// space, and a collision here would wrongly match two different elements.
const KEY_SEP = String.fromCharCode(0);

function elementKey(el: PageElement): string {
  return el.role + KEY_SEP + el.name;
}
