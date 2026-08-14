import type { Metadata } from "next";
import { ReportView } from "../../ReportView";

export const metadata: Metadata = {
  title: "Scan report — SlopStopper",
  robots: { index: false, follow: false }, // a specific repo's findings aren't something search engines should index
};

interface ReportPageProps {
  params: Promise<{ owner: string; repo: string }>;
}

export default async function ReportPage({ params }: ReportPageProps) {
  const { owner, repo } = await params;
  return <ReportView owner={owner} repo={repo} />;
}
