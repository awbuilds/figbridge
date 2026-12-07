import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { glob } from "astro/loaders";

const docs = defineCollection({
  loader: glob({
    pattern: "**/*.md",
    base: "./src/content/docs",
    generateId: ({ entry }) =>
      entry
        .replace(/\.md$/i, "")
        .toLowerCase()
        .replace(/[^a-z0-9/-]+/g, "-"),
  }),
  schema: z.object({
    title: z.string(),
    description: z.string().default(""),
    source: z.string(),
    group: z.string().default("reference"),
    order: z.number().default(99),
  }),
});

const changelog = defineCollection({
  loader: glob({
    pattern: "**/*.md",
    base: "./src/content/changelog",
    generateId: ({ entry }) => entry.replace(/\.md$/i, "").toLowerCase(),
  }),
  schema: z.object({
    title: z.string(),
    description: z.string().default(""),
    fallback: z.boolean().default(false),
  }),
});

export const collections = { docs, changelog };
