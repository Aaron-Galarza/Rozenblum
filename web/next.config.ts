import type { NextConfig } from "next";

const tunnelHost = (() => {
  if (process.env.NODE_ENV !== "development" || !process.env.NEXT_PUBLIC_API_URL) return null;
  try {
    const url = new URL(process.env.NEXT_PUBLIC_API_URL);
    return url.hostname.endsWith(".trycloudflare.com") ? url.hostname : null;
  } catch {
    return null;
  }
})();

const nextConfig: NextConfig = {
  agentRules: false,
  poweredByHeader: false,
  async redirects() {
    return [{
      source: "/areas/derecho-contencioso-administrativo",
      destination: "/areas/derecho-administrativo",
      permanent: true,
    }];
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "SAMEORIGIN" },
        { key: "Content-Security-Policy", value: "base-uri 'self'; object-src 'none'; frame-ancestors 'self'" },
      ],
    }];
  },
  reactStrictMode: true,
  allowedDevOrigins: tunnelHost ? [tunnelHost] : [],
  // The shared workspace package ships TypeScript source; Next compiles it.
  transpilePackages: ["@rozenblum/shared"],
  experimental: {
    // Keep visual fidelity to the Figma export: no automatic font optimisation.
    optimizePackageImports: [],
  },
};

export default nextConfig;
