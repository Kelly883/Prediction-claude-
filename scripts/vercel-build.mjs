// Vercel build: apply pending Prisma migrations before building, but only
// on production deployments. Preview deployments must never migrate the
// production database (they may share env vars). `migrate deploy` is
// idempotent: already-applied migrations are skipped.
import { execSync } from 'node:child_process';

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });

if (process.env.VERCEL_ENV === 'production') {
  if (!process.env.DIRECT_URL) {
    throw new Error('DIRECT_URL is required for production migrations');
  }
  console.log('[vercel-build] production: running prisma migrate deploy');
  run('npx prisma migrate deploy');
} else {
  console.log(`[vercel-build] VERCEL_ENV=${process.env.VERCEL_ENV ?? 'unset'}: skipping migrations`);
}

run('npx prisma generate');
run('npx next build');
