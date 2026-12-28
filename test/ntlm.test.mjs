import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ntHash, ntowfv2, ntlmv2Response } from '../src/core/ntlm.mjs';

const hex = (b) => Buffer.from(b).toString('hex');
const H = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex');

const SERVER_CHALLENGE = H('0123456789abcdef');
const CLIENT_CHALLENGE = Buffer.alloc(8, 0xaa);
const TIME = Buffer.alloc(8);
const TARGET_INFO = H(`0200 0c00 44006f006d00610069006e00
                       0100 0c00 53006500720076006500720000000000`);

test('NTLMv2: MS-NLMP §4.2.4 NT hash, NTOWFv2, LMv2, NTProofStr, SessionBaseKey', () => {
  const nt = ntHash('Password');
  assert.equal(hex(nt), 'a4f49c406510bdcab6824ee7c30fd852');
  const ntowf = ntowfv2(nt, 'User', 'Domain');
  assert.equal(hex(ntowf), '0c868a403bfd7a93a3001ef22ef02e3f');
  const r = ntlmv2Response({ ntowf, serverChallenge: SERVER_CHALLENGE, clientChallenge: CLIENT_CHALLENGE, timestamp: TIME, targetInfo: TARGET_INFO });
  assert.equal(hex(r.lmChallengeResponse), '86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa');
  assert.equal(hex(r.ntProofStr), '68cd0ab851e51c96aabc927bebef6a1c');
  assert.equal(hex(r.sessionBaseKey), '8de40ccadbc14a82f15cb0ad0de95ca3');
  const temp = Buffer.concat([H('0101000000000000'), TIME, CLIENT_CHALLENGE, Buffer.alloc(4), TARGET_INFO, Buffer.alloc(4)]);
  assert.equal(hex(r.ntChallengeResponse), hex(Buffer.concat([r.ntProofStr, temp])));
});

