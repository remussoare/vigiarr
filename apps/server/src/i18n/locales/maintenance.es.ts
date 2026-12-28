import type { maintenance as en } from './maintenance.en.js';
import type { Catalog } from '../types.js';

/** Textos en español del área «maintenance». Mismas claves que en `maintenance.en.ts`. */
export const maintenance: Catalog<typeof en> = {
  'error.testNotStarted': 'No se pudo lanzar el test',
  'error.checkNotStarted': 'No se pudo lanzar la comprobación',
  'error.smartReadFailed': 'La lectura SMART ha fallado',
  'detail.exitCode': 'código {code}',
  'note.noResultInTime': 'sin resultado en el tiempo esperado',
  'note.diskIdle': 'el disco no está haciendo el test y no ha dejado resultado',
};
