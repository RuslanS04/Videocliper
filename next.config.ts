import type { NextConfig } from "next";

// The desktop build (scripts/build-desktop.mjs) needs a self-contained server.
const standalone = process.env.KESIT_STANDALONE === "1";

const nextConfig: NextConfig = {
  output: standalone ? "standalone" : undefined,
  outputFileTracingRoot: process.cwd(),
  serverExternalPackages: ["@electric-sql/pglite", "yauzl", "undici"],
  outputFileTracingIncludes: standalone ? { "/**": ["./node_modules/@electric-sql/pglite/dist/**/*"] } : undefined,
  outputFileTracingExcludes: {
    "/**": ["./desktop/**", "./release/**", "./.desktop-build/**", "./tests/**", "./scripts/**"],
  },
  poweredByHeader: false,
  // No next/image optimization: avoids bundling platform-specific native code (sharp).
  images: { unoptimized: true },
};

export default nextConfig;
