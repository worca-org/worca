// src/core/gitea-credentials.mjs
// Gitea credentials: the listed hosts that are not Forgejo (gitea-family-credentials.mjs), under WORCA_GITEA_*.
import { makeHostListCredentials } from './gitea-family-credentials.mjs';

const c = makeHostListCredentials('gitea');
export const giteaHosts = c.hosts;
export const readGiteaCredentials = c.read;
export const giteaEnv = c.gitEnv;
export const giteaAuthHeader = c.authHeader;
export const giteaConfigured = c.configured;
export const giteaCredentialWarnings = c.warnings;
