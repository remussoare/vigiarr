import type { errors as en } from './errors.en.js';
import type { Catalog } from '../types.js';

/** Textos en español del área «errors». Mismas claves que en `errors.en.ts` (el compilador y la prueba de paridad lo exigen). */
export const errors: Catalog<typeof en> = {};
