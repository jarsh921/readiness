import { NextResponse, type NextRequest } from "next/server";

// Seeded issue: reflects an arbitrary Origin back verbatim while also
// allowing credentials — the dangerous CORS combination.
export async function GET(request: NextRequest) {
  const origin = request.headers.get("origin") ?? "*";
  return NextResponse.json(
    { data: "public" },
    {
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
      },
    },
  );
}
