/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Emit .next/standalone with only the traced runtime dependencies so the
  // production image ships the server plus its needed modules instead of the
  // whole node_modules tree (~1.3 GB). `next dev` and `next start` are
  // unaffected; the Dockerfile runs the generated server.js.
  output: "standalone",
};

export default nextConfig;
