import type { MetadataRoute } from "next";

// Next.js's file-based manifest convention — auto-served at
// /manifest.webmanifest with a <link rel="manifest"> injected into <head>,
// no layout.tsx wiring needed. icon.png/apple-icon.png alone cover the
// desktop tab favicon and iOS's "Add to Home Screen" icon, but Android
// Chrome's home-screen/PWA-install icon is read from this manifest's own
// icons array, not from those two files — that's the gap that was leaving
// the icon missing specifically on mobile.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "SlopStopper",
    short_name: "SlopStopper",
    description: "Production-readiness scan for your live app",
    start_url: "/",
    display: "standalone",
    background_color: "#0b0e14",
    theme_color: "#0b0e14",
    icons: [
      { src: "/icon.png", sizes: "512x512", type: "image/png" },
      { src: "/icon.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
