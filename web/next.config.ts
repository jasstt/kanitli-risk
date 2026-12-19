import path from "node:path";
import type { NextConfig } from "next";

// STATIC_EXPORT=1 builds a static site into web/out for GitHub Pages; PAGES_BASE_PATH is the
// repository sub-path (e.g. /kanitli-risk). Cache Components and Partial Prefetching are not
// supported with static exports (Next.js docs, guides/static-exports), so they are off there.
const staticExport = process.env.STATIC_EXPORT === "1";
const basePath = process.env.PAGES_BASE_PATH || undefined;

const nextConfig: NextConfig = {
  cacheComponents: !staticExport,
  partialPrefetching: !staticExport,
  ...(staticExport && { output: "export", trailingSlash: true, basePath }),
  turbopack: {
    // Pin the root: a stray package-lock.json in the user's home dir confuses detection.
    root: path.resolve(__dirname),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
