import { describe, it, expect } from 'vitest';
import {
  issueAccessToken,
  issueRefreshToken,
  issueTwoFactorChallengeToken,
  verifyAccessToken,
  verifyRefreshToken,
  verifyTwoFactorChallengeToken,
} from '@/lib/auth';

// Regression: the 2FA challenge token shares the access secret and
// verifyAccessToken checked no `type` claim, so a challenge token set as
// the access_token cookie was accepted as a full session (2FA bypass).
describe('token type separation', () => {
  it('challenge token is NOT accepted as an access token', async () => {
    const challenge = await issueTwoFactorChallengeToken('user-1');
    expect(await verifyAccessToken(challenge)).toBeNull();
    expect(await verifyTwoFactorChallengeToken(challenge)).toEqual({ sub: 'user-1' });
  });

  it('access token is not accepted as challenge or refresh token', async () => {
    const access = await issueAccessToken({ sub: 'user-1', role: 'user', tv: 3 });
    expect(await verifyAccessToken(access)).toEqual({ sub: 'user-1', role: 'user', tv: 3 });
    expect(await verifyTwoFactorChallengeToken(access)).toBeNull();
    expect(await verifyRefreshToken(access)).toBeNull();
  });

  it('refresh token is not accepted as an access token', async () => {
    const refresh = await issueRefreshToken('user-1', 0);
    expect(await verifyAccessToken(refresh)).toBeNull();
    const payload = await verifyRefreshToken(refresh);
    expect(payload?.sub).toBe('user-1');
    expect(payload?.jti).toBeTruthy();
  });

  it('garbage tokens are rejected', async () => {
    expect(await verifyAccessToken('not-a-jwt')).toBeNull();
    expect(await verifyAccessToken('')).toBeNull();
  });
});
