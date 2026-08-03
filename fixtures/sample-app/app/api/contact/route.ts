import { cookies } from "next/headers";

// Seeded issue: this is the real backend for the contact form (app/contact/page.tsx),
// a mutating endpoint with no rate-limiting library/identifier anywhere in this
// file — should trip security.missing-rate-limit.
//
// Seeded issue: it also reads a session cookie to authenticate the request
// (rather than a bearer token), with no cross-site-forgery protection
// anywhere in this file or a root middleware.ts (neither exists in this
// fixture) — should trip the sibling check one file over in this same
// directory group.
export async function POST(req: Request) {
  const session = cookies().get("session");
  if (!session) {
    return Response.json({ error: "not authenticated" }, { status: 401 });
  }

  const formData = await req.formData();
  const email = formData.get("email");

  return Response.json({ ok: true, email });
}
