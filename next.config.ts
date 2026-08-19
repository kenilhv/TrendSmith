import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server build for the AgentBox Docker container.
  output: "standalone",
  // Native module — must stay external to the server bundle.
  serverExternalPackages: ["better-sqlite3", "sharp"],
};

export default nextConfig;
