import type { connections as en } from './connections.en.js';
import type { Catalog } from '../types.js';

/** Textos en español del área «connections». Mismas claves que en `connections.en.ts`. */
export const connections: Catalog<typeof en> = {
  'probe.dockerSocket': 'socket de Docker no accesible ({code})',
  'probe.badApiKey': 'clave de API incorrecta ({status})',
  'probe.badApiKeyOrPermissions': 'clave de API incorrecta o sin permisos',
  'probe.badCredentials': 'usuario o contraseña incorrectos',
  'probe.badToken': 'token incorrecto ({status})',
  'probe.okModels_one': '{name} OK ({count} modelo)',
  'probe.okModels_other': '{name} OK ({count} modelos)',
  'decryptFailed': 'No se puede descifrar la clave (¿cambió VIGIARR_SECRET_KEY?)',
};
