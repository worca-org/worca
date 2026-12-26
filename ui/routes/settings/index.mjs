import * as m_settings_notifications_and_onboarding from './notifications-and-onboarding.mjs';
import * as m_settings_exec_env from './exec-env.mjs';
import * as m_settings_security from './security.mjs';
import * as m_settings_memory from './memory.mjs';
import * as m_settings_settings from './settings.mjs';
import * as m_settings_secrets from './secrets.mjs';
import * as m_settings_config from './config.mjs';
export const SEGMENTS = Object.freeze([
  Object.freeze([m_settings_notifications_and_onboarding, m_settings_exec_env, m_settings_security]),
  Object.freeze([m_settings_memory, m_settings_settings, m_settings_secrets, m_settings_config]),
  Object.freeze([]),
  Object.freeze([]),
  Object.freeze([]),
]);
