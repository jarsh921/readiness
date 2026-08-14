import type { Metadata } from "next";
import { ReportView } from "../ReportView";
import { SHOWCASE_OWNER, SHOWCASE_REPO } from "../../lib/showcasePr";

export const metadata: Metadata = {
  title: "Scan report — SlopStopper",
};

// The landing page's real-PR showcase links here instead of directly to
// /report/[owner]/[repo] so the linked URL doesn't carry the demo repo
// owner's personal GitHub username.
export default async function DemoReportPage() {
  return <ReportView owner={SHOWCASE_OWNER} repo={SHOWCASE_REPO} />;
}
