/** English texts for the «connections» area (probe details). See CONTRIBUTING.md > Translations. */
export const connections = {
  'probe.dockerSocket': 'Docker socket not accessible ({code})',
  'probe.badApiKey': 'wrong API key ({status})',
  'probe.badApiKeyOrPermissions': 'wrong API key or missing permissions',
  'probe.badCredentials': 'wrong username or password',
  'probe.badToken': 'wrong token ({status})',
  'probe.okModels_one': '{name} OK ({count} model)',
  'probe.okModels_other': '{name} OK ({count} models)',
  'decryptFailed': 'The key cannot be decrypted (did VIGIARR_SECRET_KEY change?)',
} as const satisfies Record<string, string>;
