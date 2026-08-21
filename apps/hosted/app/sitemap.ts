import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://theslopstopper.com";
  const routes = ["", "/report/demo", "/privacy", "/terms", "/sales-policy"];

  return routes.map((route) => ({
    url: `${base}${route}`,
    lastModified: new Date(),
  }));
}
