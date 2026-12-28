/** English texts for the «docker» area. Add keys here (flat, dot-separated, e.g. 'disk.full'); see CONTRIBUTING.md > Translations. */
export const docker = {
  'unavailable.noResponse': 'Docker is not responding',
  'health.restarts.title': '{n} restarts in 24 h',
  'health.restarts.detail': '{n} in the last 7 days',
  'health.ram.title': 'RAM twice the usual',
  'health.ram.detail': '{now} (7-day average: {avg})',
  'health.cpu.title': 'High sustained CPU',
  'health.cpu.detail': '{pct} % average over the last 15 min',
  'health.logSize.title': 'The log is growing a lot',
  'health.logSize.detail': '{size}',
  'health.logSize.detailUnlimited': '{size} · no size limit (max-size)',
  'health.logErrors.title': 'Repeated errors: {list}',
  'health.logErrors.item': '«{key}» {n} times in the last 300 lines',
} as const satisfies Record<string, string>;
