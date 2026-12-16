import { redis } from './redis';

const CACHE_TTL_SECONDS = Number(process.env.FX_CACHE_TTL_SECONDS ?? 6 * 60 * 60); // 6h (design doc Section 9)

/**
 * Converts a caught error into a single safe log-only string. Provider fetch
 * errors can embed the full request URL and arbitrary response text, so we
 * keep only the error name/message and strip control characters to prevent
 * log-line forgery or terminal escape injection.
 */
function safeErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 300);
}

/**
 * Caching is an optimization, not a requirement — if Redis is unreachable
 * or misconfigured, the correct behavior is "skip the cache, fetch live
 * every time" (slower, still correct), not "fail the whole subscription
 * attempt." Same fail-open reasoning as lib/ratelimit.ts, applied here
 * since this sits on the payment path: a non-Nigerian user subscribing
 * calls this to convert NGN to USD, and a Redis outage shouldn't be able
 * to block that.
 */
export async function getFxRate(from: string, to: string): Promise<number> {
  const cacheKey = `fx:${from}:${to}`;

  try {
    const cached = await redis.get<number>(cacheKey);
    if (cached && typeof cached === 'number' && !isNaN(cached) && cached > 0) {
      assertPlausibleRate(from, to, cached);
      return cached;
    }
  } catch (err) {
    console.error('FX cache read failed, fetching live rate instead:', safeErrorMessage(err));
  }

  const rate = await fetchFromProvider(from, to);
  assertPlausibleRate(from, to, rate);

  try {
    await redis.set(cacheKey, rate, { ex: CACHE_TTL_SECONDS });
  } catch (err) {
    console.error('FX cache write failed (rate still returned, just not cached):', safeErrorMessage(err));
  }

  return rate;
}

/** Reject malformed/inverted rates that would misprice every checkout. */
export function assertPlausibleRate(from: string, to: string, rate: number): void {
  if (!Number.isFinite(rate) || rate <= 0) throw new Error(`Implausible FX rate ${from}->${to}`);
  const pair = `${from.toUpperCase()}->${to.toUpperCase()}`;
  // NGN per USD has ranged roughly 300-3000 in the modern era; allow a wide
  // band but reject inversions (1450 instead of 0.00069) and garbage.
  if (pair === 'NGN->USD' && (rate < 1 / 10000 || rate > 1 / 100)) {
    throw new Error(`Implausible FX rate ${pair}: outside sanity band`);
  }
  if (pair === 'USD->NGN' && (rate < 100 || rate > 10000)) {
    throw new Error(`Implausible FX rate ${pair}: outside sanity band`);
  }
}

async function fetchFromProvider(from: string, to: string): Promise<number> {
  const fromUpper = from.toUpperCase();
  const toUpper = to.toUpperCase();

  // 1. Primary: open.er-api.com (No API key needed, reliable real-time rates)
  try {
    const res = await fetch(`https://open.er-api.com/v6/latest/${fromUpper}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.rates && typeof data.rates[toUpper] === 'number') {
        return Number(data.rates[toUpper]);
      }
      // In case the response is in a legacy result format
      if (typeof data.result === 'number') {
        return Number(data.result);
      }
    }
  } catch (err) {
    console.warn(`Primary FX provider failed for ${fromUpper}->${toUpper}:`, safeErrorMessage(err));
  }

  // 2. Secondary fallback: fawazahmed0 currency API
  try {
    const res = await fetch(
      `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${from.toLowerCase()}.json`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      }
    );
    if (res.ok) {
      const data = await res.json();
      const fromRates = data[from.toLowerCase()];
      if (fromRates && typeof fromRates[to.toLowerCase()] === 'number') {
        return Number(fromRates[to.toLowerCase()]);
      }
    }
  } catch (err) {
    console.warn(`Secondary FX provider failed for ${from}->${to}:`, safeErrorMessage(err));
  }

  // 3. Static fallback rates to guarantee payments never break even under total provider downtime
  console.error('FX providers unavailable; using static fallback rate — investigate');
  if (fromUpper === 'NGN' && toUpper === 'USD') return 1 / 1450; // ~0.00069 USD per NGN
  if (fromUpper === 'USD' && toUpper === 'NGN') return 1450;
  if (fromUpper === toUpper) return 1;

  throw new Error(`Unable to determine FX conversion rate for ${from} to ${to}`);
}
