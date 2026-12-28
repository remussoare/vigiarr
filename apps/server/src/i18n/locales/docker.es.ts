import type { docker as en } from './docker.en.js';
import type { Catalog } from '../types.js';

/** Textos en español del área «docker». Mismas claves que en `docker.en.ts` (el compilador y la prueba de paridad lo exigen). */
export const docker: Catalog<typeof en> = {
  'unavailable.noResponse': 'Docker no responde',
  'health.restarts.title': '{n} reinicios en 24 h',
  'health.restarts.detail': '{n} en los últimos 7 días',
  'health.ram.title': 'RAM el doble de lo normal',
  'health.ram.detail': '{now} (media de 7 días: {avg})',
  'health.cpu.title': 'CPU alta sostenida',
  'health.cpu.detail': '{pct} % de media en los últimos 15 min',
  'health.logSize.title': 'El log crece mucho',
  'health.logSize.detail': '{size}',
  'health.logSize.detailUnlimited': '{size} · sin límite de tamaño (max-size)',
  'health.logErrors.title': 'Errores repetidos: {list}',
  'health.logErrors.item': '«{key}» {n} veces en las últimas 300 líneas',
};
