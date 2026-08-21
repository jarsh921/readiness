import { NextResponse, type NextRequest } from "next/server";
import { logError } from "../../lib/log";
import { checkRateLimit, getClientIp } from "../../lib/rateLimit";

// error.tsx is a Client Component — logError() called from inside it only
// reaches the browser's own console, never our server logs, so a real
// user's render crash would otherwise leave zero trace for us. This route
// exists purely to bridge that one gap back to server-side logging.
// Error reports are a few hundred bytes in practice — this is just a
// ceiling against someone deliberately POSTing an oversized body here.
const MAX_REQUEST_BYTES = 20 * 1024;

export async function POST(request: NextRequest) {
  // Unauthenticated by design (it exists to catch crashes even for
  // anonymous visitors) — the one real abuse vector is someone spamming
  // this to flood server logs, which a per-IP limit directly addresses.
  const rateLimit = checkRateLimit(`client-error:${getClientIp(request)}`, { limit: 20, windowMs: 60_000 });
  if (!rateLimit.allowed) {
    return NextResponse.json({ ok: false }, { status: 429 });
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_REQUEST_BYTES) {
    return NextResponse.json({ ok: false }, { status: 413 });
  }

  let body: { message?: unknown; stack?: unknown; digest?: unknown; url?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  logError("client-error-boundary", "unhandled render error reported by browser", {
    message: typeof body.message === "string" ? body.message : undefined,
    stack: typeof body.stack === "string" ? body.stack.slice(0, 4000) : undefined,
    digest: typeof body.digest === "string" ? body.digest : undefined,
    url: typeof body.url === "string" ? body.url : undefined,
  });

  return NextResponse.json({ ok: true });
}
