import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,

  // Proxy Firebase Auth handlers so Google sign-in shows www.tatai.cloud
  // instead of tatai-d1fe3.firebaseapp.com
  async rewrites() {
    return [
      {
        source: "/__/auth/:path*",
        destination: "https://tatai-d1fe3.firebaseapp.com/__/auth/:path*",
      },
    ];
  },

  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          // Remove headers that reveal the tech stack
          { key: "X-Powered-By", value: "" },
          { key: "Server", value: "tatai" },
          // Security headers
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          // Camera and microphone are used by voice and video calls; nothing else is needed.
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(), payment=(self \"https://www.paypal.com\"), usb=(), bluetooth=()" },
          { key: "Content-Security-Policy", value: "object-src 'none'; base-uri 'self'; frame-ancestors 'none'" },
        ],
      },
      {
        // For API routes, remove all AI SDK / Vercel trace headers
        source: "/api/(.*)",
        headers: [
          { key: "X-Vercel-Ai-Ui-Message-Stream", value: "" },
          { key: "X-Matched-Path", value: "" },
          { key: "X-Vercel-Cache", value: "" },
          { key: "X-Vercel-Id", value: "" },
          { key: "X-Accel-Buffering", value: "" },
          { key: "Server", value: "tatai" },
        ],
      },
    ];
  },
};

export default nextConfig;
