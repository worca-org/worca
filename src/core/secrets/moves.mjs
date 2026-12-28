import { detectDeployment } from '../deployment.mjs';
import { isRemoteMode, readRemoteAccessConfig } from '../remote-access.mjs';

export function movesSavedKeys(env = process.env) {
  let remoteMode = false;
  try { remoteMode = isRemoteMode(readRemoteAccessConfig(env)); } catch {}
  return detectDeployment(env, { remoteMode }) === 'local';
}
