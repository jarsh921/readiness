import type { ReactNode } from "react";

const LAST_UPDATED = "August 13, 2026";

export function LegalPageShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-14">
      <div>
        <h1 className="text-xl font-semibold text-ink">{title}</h1>
        <p className="mt-1 text-xs text-ink-faint">Last updated: {LAST_UPDATED}</p>
      </div>

      <div className="flex flex-col gap-6 text-sm leading-relaxed text-ink-dim [&_h2]:mt-2 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:text-ink [&_li]:ml-4 [&_li]:list-disc [&_p]:leading-relaxed [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-1.5">
        {children}
      </div>
    </main>
  );
}
