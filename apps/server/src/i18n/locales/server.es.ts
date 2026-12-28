import type { server as en } from './server.en.js';
import type { Catalog } from '../types.js';

/** Textos en español del área «server». Mismas claves que en `server.en.ts`. */
export const server: Catalog<typeof en> = {
  'project.noComposeFile': 'el proyecto no tiene un fichero compose válido',
  'project.fileConflict': 'conflicto en {path}: cambió fuera, revísalo antes de desplegar',
  'project.composeFailed': 'fallo de compose',
  'project.unknownError': 'error desconocido',
  'project.envHeader': '# .env de {name}',
  'compose.invalidConfig': 'configuración no válida',
  'compose.invalidContent': 'contenido no válido',
  'compose.unreadableProject': 'no se puede leer el proyecto',
  'compose.cannotParse': 'no se pudo interpretar la configuración efectiva',
  'compose.outputTruncated': '…(salida truncada)',
  'compose.failedWithCode': 'compose {cmd} falló (código {code})',
  'smart.selfTestFailed': 'el disco no supera su autodiagnóstico SMART',
  'smart.reallocated': '{n} sectores reasignados',
  'smart.pending': '{n} sectores pendientes',
  'smart.uncorrectable': '{n} sectores incorregibles',
  'smart.reallocatedWas': '{n} sectores reasignados (antes {was})',
  'smart.pendingWas': '{n} sectores pendientes (antes {was})',
  'smart.uncorrectableWas': '{n} sectores incorregibles (antes {was})',
  'smart.temperature': 'temperatura {temp} °C',
  'raid.noErrors': 'sin errores',
  'raid.mismatches': '{n} incoherencias',
  'demo.logStart': 'arrancando',
  'demo.logFailed': 'algo falló',
  'demo.shell': 'modo demo, sin contenedor real',
};
