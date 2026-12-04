import type { NextConfig } from "next";

/**
 * E-sign signing app (design record §9.2a, SA-1). Its own app root: turbopack.root is THIS
 * directory, so nothing outside it (no Toolbox route, action, middleware or module) can be in the
 * build. Security headers are set per request in proxy.ts (the CSP carries a per-request nonce).
 */
const nextConfig: NextConfig = {
  turbopack: { root: __dirname },
  poweredByHeader: false,
  reactStrictMode: true,
  // Static assets skip proxy.ts; they still get the non-CSP hardening.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
