import { describe, expect, it } from 'vitest';
import { cookieFrom, fetchCsrf } from './helpers/cookies';
import { createUser } from './helpers/factories';
import { API, bearer, useTestApp } from './helpers/app';

const t = useTestApp();

/** Signs in like a browser and returns what that browser holds. */
async function signIn(email: string, password: string) {
  const res = await t.http().post(`${API}/auth/login`).send({ email, password }).expect(200);
  return { token: res.body.token as string, access: cookieFrom(res, 'access_token')!, refresh: cookieFrom(res, 'refresh_token')! };
}

async function refresh(refreshCookie: string) {
  const csrf = await fetchCsrf(t);
  return t
    .http()
    .post(`${API}/auth/refresh`)
    .set({ Cookie: `${refreshCookie}; ${csrf.cookie}`, 'X-CSRF-Token': csrf.token });
}

describe('change password', () => {
  it('sets the new password, keeps this device signed in and signs every other device out', async () => {
    const { password } = await createUser({ email: 'nisha@test.dev' });
    const laptop = await signIn('nisha@test.dev', password);
    const phone = await signIn('nisha@test.dev', password);

    const csrf = await fetchCsrf(t);
    const res = await t
      .http()
      .post(`${API}/auth/change-password`)
      .set({ Cookie: `${laptop.access}; ${laptop.refresh}; ${csrf.cookie}`, 'X-CSRF-Token': csrf.token })
      .send({ currentPassword: password, newPassword: 'brand-new-pass' })
      .expect(200);
    expect(res.body).toMatchObject({ ok: true, signedOut: 1 });
    expect(cookieFrom(res, 'access_token')).toBeDefined();

    // Access tokens issued before the change stop working; the one it returned works.
    await t.http().get(`${API}/auth/me`).set(bearer(laptop.token)).expect(401);
    await t.http().get(`${API}/auth/me`).set(bearer(res.body.token)).expect(200);
    // This device's session survives, the phone's does not.
    expect((await refresh(laptop.refresh)).status).toBe(200);
    const phoneRefresh = await refresh(phone.refresh);
    expect(phoneRefresh.status).toBe(401);
    expect(phoneRefresh.body.error).toBe('Session has been revoked');

    await t.http().post(`${API}/auth/login`).send({ email: 'nisha@test.dev', password }).expect(401);
    await t.http().post(`${API}/auth/login`).send({ email: 'nisha@test.dev', password: 'brand-new-pass' }).expect(200);
  });

  it('signs out every session when the caller has no refresh cookie (an API client)', async () => {
    const { password, token } = await createUser({ email: 'api@test.dev' });
    const browser = await signIn('api@test.dev', password);

    const res = await t
      .http()
      .post(`${API}/auth/change-password`)
      .set(bearer(token))
      .send({ currentPassword: password, newPassword: 'brand-new-pass' })
      .expect(200);
    expect(res.body.signedOut).toBe(1);
    expect((await refresh(browser.refresh)).status).toBe(401);
    await t.http().get(`${API}/auth/me`).set(bearer(res.body.token)).expect(200);
  });

  it('refuses a wrong current password, and throttles guesses like the sign-in form', async () => {
    const { password, token } = await createUser({ email: 'guess@test.dev' });
    for (let i = 0; i < 3; i++) {
      const res = await t
        .http()
        .post(`${API}/auth/change-password`)
        .set(bearer(token))
        .send({ currentPassword: 'wrong-password', newPassword: 'brand-new-pass' })
        .expect(400);
      expect(res.body.details).toEqual([{ path: 'currentPassword', message: 'Your current password is incorrect' }]);
    }
    const throttled = await t
      .http()
      .post(`${API}/auth/change-password`)
      .set(bearer(token))
      .send({ currentPassword: password, newPassword: 'brand-new-pass' })
      .expect(429);
    expect(throttled.body.error).toMatch(/Too many failed attempts/);
    await t.http().get(`${API}/auth/me`).set(bearer(token)).expect(200);
  });

  it('refuses a new password equal to the current one', async () => {
    const { password, token } = await createUser();
    const res = await t
      .http()
      .post(`${API}/auth/change-password`)
      .set(bearer(token))
      .send({ currentPassword: password, newPassword: password })
      .expect(400);
    expect(res.body.details.map((d: { path: string }) => d.path)).toEqual(['newPassword']);
    await t.http().get(`${API}/auth/me`).set(bearer(token)).expect(200);
  });

  it('applies the sign-up password rules and requires a signed-in user', async () => {
    const { password, token } = await createUser();
    const res = await t
      .http()
      .post(`${API}/auth/change-password`)
      .set(bearer(token))
      .send({ currentPassword: password, newPassword: '123' })
      .expect(400);
    expect(res.body.details.map((d: { path: string }) => d.path)).toEqual(['newPassword']);
    await t.http().post(`${API}/auth/change-password`).send({ currentPassword: password, newPassword: 'brand-new-pass' }).expect(401);
  });
});
