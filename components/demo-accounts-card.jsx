'use client';
// Build-time flag: NEXT_PUBLIC_* values are inlined by the Next.js compiler,
// so production builds (default false) tree-shake this card away entirely.
const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';

// Shared password for every seeded demo account (scripts/vercel-demo-data/seed.json).
const DEMO_PASSWORD = 'Demo@1234';

const ACCOUNTS = [
  { label: 'Superadmin', number: '1000' },
  { label: 'مدیر سیستم', number: '1001' },
  { label: 'معاونت', number: '2001' },
  { label: 'امضاکننده', number: '3001' },
  { label: 'کاربر', number: '4001' },
];

/**
 * Demo-credentials card shown under the login form on the public demo build.
 * Clicking a row fills the personnel-number field; the visitor still types
 * the (public) password themselves.
 */
export default function DemoAccountsCard({ onSelectNumber }) {
  if (!DEMO_MODE) return null;

  return (
    <div className="border-border mt-4 space-y-2 rounded-md border border-dashed p-3 text-sm">
      <p className="text-muted-foreground text-center">
        حساب‌های نمایشی — رمز عبور همه: <span dir="ltr" className="font-mono">{DEMO_PASSWORD}</span>
      </p>
      <ul className="space-y-1">
        {ACCOUNTS.map((account) => (
          <li key={account.number}>
            <button
              type="button"
              onClick={() => onSelectNumber?.(account.number)}
              className="hover:bg-accent flex w-full items-center justify-between rounded px-2 py-1 cursor-pointer"
            >
              <span>{account.label}</span>
              <span dir="ltr" className="font-mono text-muted-foreground">{account.number}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
