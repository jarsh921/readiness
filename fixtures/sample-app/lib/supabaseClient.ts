import { createClient } from "@supabase/supabase-js";

// Seeded issue: no supabase/migrations policy files exist anywhere in this
// fixture repo, so the missing-RLS heuristic should fire.
export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
);
