/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Emit .next/standalone with only the traced runtime dependencies so the
  // production image ships the server plus its needed modules instead of the
  // whole node_modules tree (~1.3 GB). Vercel builds its own output, so the
  // flag is only set for the Docker image (branch vercel-demo).
  ...(process.env.VERCEL ? {} : { output: "standalone" }),
};

export default nextConfig;
