import { makeHostListCredentials } from './gitea-family-credentials.mjs';

const c = makeHostListCredentials('forgejo');
export const forgejoHosts = c.hosts;
export const readForgejoCredentials = c.read;
export const forgejoEnv = c.gitEnv;
export const forgejoAuthHeader = c.authHeader;
export const forgejoConfigured = c.configured;
