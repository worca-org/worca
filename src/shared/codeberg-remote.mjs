import { isGiteaHost, giteaPrUrl, parseGiteaIssueUrl, parseGiteaPrUrl } from './gitea-remote.mjs';

export const CODEBERG_HOST = 'codeberg.org';
const HOSTS = Object.freeze([CODEBERG_HOST]);

export function isCodebergHost(host) {
  return isGiteaHost(host, HOSTS);
}

export function codebergPrUrl({ owner, repo }, number) {
  return giteaPrUrl({ host: CODEBERG_HOST, owner, repo }, number);
}

export function parseCodebergPrUrl(url) {
  return parseGiteaPrUrl(url, HOSTS);
}

export function parseCodebergIssueUrl(url) {
  return parseGiteaIssueUrl(url, HOSTS);
}
