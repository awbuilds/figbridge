import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import meta from "./site.json";

// Static, base-aware site for GitHub Pages: https://awbuilds.github.io/figbridge/
export default defineConfig({
  site: meta.site,
  base: meta.base,
  output: "static",
  trailingSlash: "always",
  build: {
    format: "directory",
  },
  integrations: [
    sitemap({
      filter: (page) => !page.includes("/404"),
    }),
  ],
  markdown: {
    shikiConfig: {
      theme: "github-light",
      wrap: false,
    },
  },
});
