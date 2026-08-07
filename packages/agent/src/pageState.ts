import type { Page } from "playwright";

export interface PageElement {
  ref: number;
  role: string;
  name: string;
}

export interface PageState {
  url: string;
  title: string;
  elements: PageElement[];
  /** "accessibility" when semantic roles/ARIA attributes covered the interactive surface; "dom-fallback" when we had to widen to non-semantic elements (onclick/tabindex divs) too */
  source: "accessibility" | "dom-fallback";
}

export interface PageDriver {
  getState(): Promise<PageState>;
  click(ref: number): Promise<void>;
  fill(ref: number, value: string): Promise<void>;
  select(ref: number, value: string): Promise<void>;
  isVisible(ref: number): Promise<boolean>;
  currentUrl(): string;
}

const REF_ATTR = "data-agent-ref";

// "summary" (a <details> disclosure toggle) has an *implicit* ARIA role of
// button, invisible to a plain [role='button'] attribute selector since
// nothing ever writes that role onto the DOM node — it's computed, not
// literal. Found live: a whole punch list of findings (each row is a
// <details><summary>) and the "Context questions"/"Have a coverage report?"
// accordions were completely invisible to the agent as a result — it had no
// way to expand or even notice them, and reasonably (if wrongly) latched
// onto the nearest score-labeled thing it COULD see (a history-panel
// button) as if that were how to view scan results.
const SEMANTIC_SELECTOR =
  "button, a[href], input, textarea, select, summary, [role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='tab'], [role='menuitem'], [role='switch'], [role='combobox'], [role='searchbox'], [role='status']";
const NON_SEMANTIC_SELECTOR = "[onclick], [tabindex]:not([tabindex='-1'])";

// Client-hydration race, found while dogfooding against a real app: a
// heavily client-rendered page's initial server HTML can be almost entirely
// empty (a shell + font preloads) until React hydrates and renders the
// actual interactive content — which happens after `page.goto()` resolves.
// Snapshotting immediately reads "no interactive elements" on a page that's
// just still loading. Retry with a short backoff before accepting an empty
// result; a page that's genuinely empty just pays a bit of extra latency.
const HYDRATION_RETRY_ATTEMPTS = 4;
const HYDRATION_RETRY_DELAY_MS = 500;

/**
 * Wraps a Playwright Page with a stable ref-index scheme: elements are
 * tagged with a temporary data-attribute so the model can refer to "ref 3"
 * instead of a free-text description, which is far more reliable to resolve
 * back to a real element than fuzzy text matching. Screenshots are
 * deliberately never used here — this stays text-only, both for cost and
 * because a vision call isn't needed for structured, ARIA-described UI.
 */
export function createPlaywrightPageDriver(page: Page): PageDriver {
  return {
    currentUrl: () => page.url(),
    async getState(): Promise<PageState> {
      await page.evaluate((refAttr) => {
        document.querySelectorAll(`[${refAttr}]`).forEach((el) => el.removeAttribute(refAttr));
      }, REF_ATTR);

      let elements = await extract(page, SEMANTIC_SELECTOR);
      for (let attempt = 0; elements.length === 0 && attempt < HYDRATION_RETRY_ATTEMPTS; attempt++) {
        await sleep(HYDRATION_RETRY_DELAY_MS);
        elements = await extract(page, SEMANTIC_SELECTOR);
      }

      let source: PageState["source"] = "accessibility";
      if (elements.length < 2) {
        elements = await extract(page, `${SEMANTIC_SELECTOR}, ${NON_SEMANTIC_SELECTOR}`);
        source = "dom-fallback";
      }

      return { url: page.url(), title: await page.title(), elements, source };
    },
    async click(ref) {
      await locator(page, ref).click({ timeout: 5_000 });
    },
    async fill(ref, value) {
      await locator(page, ref).fill(value, { timeout: 5_000 });
    },
    async select(ref, value) {
      const target = locator(page, ref);
      try {
        await target.selectOption(value, { timeout: 5_000 });
      } catch {
        await target.selectOption({ label: value }, { timeout: 5_000 });
      }
    },
    async isVisible(ref) {
      return locator(page, ref).isVisible();
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function locator(page: Page, ref: number) {
  return page.locator(`[${REF_ATTR}="${ref}"]`);
}

async function extract(page: Page, selector: string): Promise<PageElement[]> {
  return page.evaluate(
    ({ selector, refAttr }) => {
      function accessibleName(el: Element): string {
        const aria = el.getAttribute("aria-label");
        if (aria) return aria.trim();
        const labelledBy = el.getAttribute("aria-labelledby");
        if (labelledBy) {
          const labelEl = document.getElementById(labelledBy);
          if (labelEl?.textContent) return labelEl.textContent.trim();
        }
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          if (el.placeholder) return el.placeholder.trim();
          if (el.id) {
            const label = document.querySelector(`label[for="${el.id}"]`);
            if (label?.textContent) return label.textContent.trim();
          }
        }
        const text = el.textContent?.trim();
        if (text) return text.slice(0, 100);
        return el.getAttribute("alt") ?? el.getAttribute("title") ?? "";
      }

      // getBoundingClientRect() alone isn't enough: an element nested inside
      // a *closed* <details> still reports its full, non-zero layout box
      // even though nothing is actually painted — found live, this let the
      // agent "see" and try to fill/click a file input inside a collapsed
      // accordion, burning steps on a target that was never really there.
      // checkVisibility() correctly accounts for an ancestor's
      // collapsed/hidden state; fall back to the old rect check on an
      // engine that predates it (Chromium 105+, always true for the
      // Playwright build this runs under, but cheap insurance).
      function isRenderedVisible(el: Element): boolean {
        if (typeof el.checkVisibility === "function") return el.checkVisibility();
        const rect = el.getBoundingClientRect();
        return !(rect.width === 0 && rect.height === 0);
      }

      function role(el: Element): string {
        const explicit = el.getAttribute("role");
        if (explicit) return explicit;
        const tag = el.tagName.toLowerCase();
        if (tag === "a") return "link";
        if (tag === "button") return "button";
        if (tag === "select") return "combobox";
        if (tag === "textarea") return "textbox";
        if (tag === "input") {
          const type = (el as HTMLInputElement).type;
          if (type === "checkbox") return "checkbox";
          if (type === "radio") return "radio";
          return "textbox";
        }
        return "generic";
      }

      // A file input's role() falls through to the generic "textbox" case
      // above, same as any real text field — and once it has an accessible
      // name (as it should, for real screen-reader users), it reads to the
      // model exactly like a fillable field it can type a URL into. It
      // isn't: fill() on a file input just times out waiting for an
      // "editable" state that never comes, and even click() risks opening
      // an unhandled native OS file-chooser dialog the agent has no real
      // file to satisfy anyway. Found live: the agent tried to fill() the
      // folder-picker input with a URL as its very first action, twice.
      function isFileInput(el: Element): boolean {
        return el.tagName.toLowerCase() === "input" && (el as HTMLInputElement).type === "file";
      }

      // A page can opt a whole subtree out of extraction with
      // data-agent-exclude="true" — used for static illustrative content
      // (e.g. the landing page's "example scan results" demo) that's
      // deliberately styled to look identical to a real result. An
      // accessible-name prefix alone ("Example — ...") only helps if the
      // model reliably reads and respects it every time; found live, more
      // than once, it doesn't. Excluding the subtree entirely removes the
      // failure mode at the source rather than depending on that judgment.
      function isAgentExcluded(el: Element): boolean {
        return el.closest('[data-agent-exclude="true"]') !== null;
      }

      const nodes = Array.from(document.querySelectorAll(selector));
      const out: { ref: number; role: string; name: string }[] = [];
      let ref = 0;
      for (const el of nodes) {
        if (!isRenderedVisible(el)) continue; // hidden/detached — not something the model can act on
        if (isFileInput(el)) continue; // nothing the agent can meaningfully do with this — see above
        if (isAgentExcluded(el)) continue;
        el.setAttribute(refAttr, String(ref));
        out.push({ ref, role: role(el), name: accessibleName(el) });
        ref++;
      }
      return out;
    },
    { selector, refAttr: REF_ATTR },
  );
}
