import type { ReactNode } from "react";

export const metadata = {
  title: "Sample App",
  description: "Fixture app for the production readiness diagnostic CLI",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
