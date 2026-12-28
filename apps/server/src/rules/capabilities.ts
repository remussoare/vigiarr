import type { AppDeps } from '../app.js';
import { getConnection } from '../connections/store.js';
import type { RuleCapabilities } from './support.js';

/** Is Cleanuparr configured? (with its address saved in Settings › Connections). */
export function cleanuparrConfigured(deps: AppDeps): boolean {
  try {
    return Boolean(getConnection(deps.db, deps.config.secretKey, 'cleanuparr')?.url?.trim());
  } catch {
    return false;
  }
}

/** What is connected, which determines which rules are accepted (and which triggers the editor offers). */
export function ruleCapabilities(deps: AppDeps): Required<RuleCapabilities> {
  return { cleanuparr: cleanuparrConfigured(deps) };
}
