import type { NextConfig } from 'next';

const config: NextConfig = {
  // The Docker image runs the standalone server. Vercel builds its own output, and the standalone setting has broken Vercel builds on Next 16.3.
  ...(process.env.VERCEL ? {} : { output: 'standalone' as const }),
  turbopack: { root: process.cwd() },
  serverExternalPackages: ['pg'],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default config;
