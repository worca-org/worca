import * as gitea from './gitea.mjs';
import * as forgejo from './forgejo.mjs';
import * as codeberg from './codeberg.mjs';
import { giteaCredentialWarnings } from '../gitea-credentials.mjs';

export const FAMILY_PR = Object.freeze({ gitea, forgejo, codeberg });

export function logFamilyCredentialWarnings(log) {
  for (const w of giteaCredentialWarnings()) log(w);
}
