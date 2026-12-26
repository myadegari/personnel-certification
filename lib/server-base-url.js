// Absolute URL for server-side fetches to this app's own API routes.
//
// Server Components cannot use a relative URL. Vercel sets
// VERCEL_PROJECT_PRODUCTION_URL (a bare host, no protocol) on every deployment;
// locally the dev server is on port 3000.

export function serverBaseUrl() {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return host ? `https://${host}` : "http://localhost:3000";
}
