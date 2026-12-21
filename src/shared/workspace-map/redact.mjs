// src/shared/workspace-map/redact.mjs
// The workspace map's redactor lives in src/shared/secret-redact.mjs, where chat, ticket and CI-log readers share its
// credential shapes. This path stays for the map's modules and their tests.
export { redactSecrets, redactLines, CREDENTIAL_SHAPES } from '../secret-redact.mjs';
