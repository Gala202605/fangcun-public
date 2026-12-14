import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  agentRules: false,
  distDir: ".next-vercel",
  serverExternalPackages: ["@libsql/client", "libsql"],
  experimental: {
    // vinext inspects multipart POST bodies through the Server Actions pipeline
    // before dispatching route handlers. Keep this aligned with our 12 MB
    // floor-plan upload limit so normal phone photos and PDFs reach the API.
    serverActions: {
      bodySizeLimit: "12mb",
    },
  },
};

export default nextConfig;
