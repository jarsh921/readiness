export function SiteFooter() {
  return (
    <footer className="border-t border-border py-8">
      <div className="mx-auto flex max-w-5xl flex-col gap-2 px-6 text-xs text-ink-faint sm:flex-row sm:items-center sm:justify-between">
        <p>StopSlop — free to scan, no account required.</p>
        <a href="#scan" className="text-ink-dim underline-offset-2 hover:underline">
          Scan your app
        </a>
      </div>
    </footer>
  );
}
