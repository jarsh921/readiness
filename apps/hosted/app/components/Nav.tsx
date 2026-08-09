import { cookies } from "next/headers";
import { SESSION_COOKIE_NAME, getSessionAccount } from "../lib/accounts";

// A Server Component (reads the session cookie directly, no client fetch
// needed) rendered from layout.tsx rather than page.tsx — page.tsx is a
// Client Component ("use client", uses hooks), and Client Components can't
// import and render a Server Component directly; it has to come from a
// Server Component ancestor instead.
export async function Nav() {
  const cookieStore = await cookies();
  const account = await getSessionAccount(cookieStore.get(SESSION_COOKIE_NAME)?.value);

  return (
    <nav className="border-b border-border">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
        <a href="/" className="font-mono text-sm font-semibold text-ink">
          SlopStopper
        </a>
        <div className="flex items-center gap-4 text-xs text-ink-dim">
          <a href="/#scan" className="transition-colors hover:text-ink">
            Scan your app
          </a>
          <a href="/account" className="transition-colors hover:text-ink">
            {account ? account.githubLogin : "Account"}
          </a>
        </div>
      </div>
    </nav>
  );
}
