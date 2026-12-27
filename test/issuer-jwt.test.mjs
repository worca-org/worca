import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIssuerVerifier } from '../src/core/issuer-jwt.mjs';
import { ISSUER, JWKS_URL, INSTANCE_HOST, makeIssuerKey, signIssuerJwt, jwksFetch } from './helpers/issuer-jwt.mjs';

const key = makeIssuerKey();
const make = (keysRef = { keys: [key] }, opts = {}) => {
  const fetchImpl = jwksFetch(keysRef);
  return { fetchImpl, verify: createIssuerVerifier({ issuer: ISSUER, jwksUrl: JWKS_URL, audience: INSTANCE_HOST, fetchImpl, ...opts }) };
};

test('refused: alg none / HS256, unknown kid, junk, no email or sub', async () => {
  const { verify } = make();
  assert.equal(await verify(signIssuerJwt(key, {}, { alg: 'none' })), null);
  assert.equal(await verify(signIssuerJwt(key, {}, { alg: 'HS256' })), null);
  assert.equal(await verify(signIssuerJwt(key, {}, { kid: 'nope' })), null);
  assert.equal(await verify('not.a.jwt'), null);
  assert.equal(await verify(undefined), null);
  assert.equal(await verify(signIssuerJwt(key, { email: undefined, sub: undefined })), null);
  assert.equal(await verify(signIssuerJwt(key, { email: undefined })), null, 'no email: would be attributed as local');
  assert.equal(await verify(signIssuerJwt(key, { sub: undefined })), null);
});

