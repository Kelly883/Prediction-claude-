/**
 * Server startup hook (Next.js instrumentation). Validates production
 * configuration eagerly so a misconfigured deploy fails at boot instead of
 * degrading silently per-request.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  const { validateProductionEnv } = await import('./lib/env');
  validateProductionEnv();
}
