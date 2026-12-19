import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone", // small Docker image for Fly.io
  reactStrictMode: true,
};

export default nextConfig;
