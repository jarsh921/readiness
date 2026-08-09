import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { Nav } from "./components/Nav";

export const metadata: Metadata = {
  title: "SlopStopper",
  description: "Production-readiness scan for your live app",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans antialiased">
        <Nav />
        {children}
      </body>
    </html>
  );
}
