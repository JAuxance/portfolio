import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  devIndicators: false,
  // web/ has its own lockfile inside a repo that still holds the v1 app at its
  // root: pin the workspace root so Turbopack does not pick the parent one.
  turbopack: { root: path.resolve(__dirname) },
};

export default nextConfig;
