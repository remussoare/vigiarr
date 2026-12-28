import type { notifications as en } from './notifications.en.js';
import type { Catalog } from '../types.js';

/** Textos en español del área «notifications». Mismas claves que en `notifications.en.ts` (el compilador y la prueba de paridad lo exigen). */
export const notifications: Catalog<typeof en> = {
  'emergency': 'EMERGENCIA HOGAR',
  'error.maskedToken': 'Borra el token enmascarado y escribe el nuevo completo.',
  'level.critical': 'CRÍTICO',
  'level.info': 'INFO',
  'level.severe': 'GRAVE',
  'level.warning': 'AVISO',
  'reminder.daily': ' · [Sigue sin resolverse · aviso diario]',
  'reminder.first': ' · [Recordatorio 1/2]',
  'reminder.last': ' · [Último recordatorio]',
  'resolved.detail': 'La incidencia ha quedado solucionada o el servicio ha recuperado su estado normal.',
  'resolved.tag': 'RESUELTO',
  'resolved.title': 'Resuelto: {title}',
  'source': 'Origen: {source}',
  'source.casa': 'casa',
  'source.docker': 'docker',
  'source.media': 'media',
  'source.servidor': 'servidor',
  'test.ntfy.home.detail': '¡Tu canal ntfy está correctamente configurado y listo para recibir alertas de domótica y seguridad!',
  'test.ntfy.home.title': '🏠 Alerta de prueba de Hogar (ntfy)',
  'test.ntfy.server.detail': '¡Tu servidor ntfy está correctamente configurado y enlazado con Vigiarr!',
  'test.ntfy.server.title': '🖥️ Alerta de prueba de Servidor (ntfy)',
  'test.openAlerts': 'Abrir Avisos',
  'test.telegram.home.detail': '¡Tu bot de Telegram está configurado y listo para recibir alertas de domótica y seguridad del hogar!',
  'test.telegram.home.title': '🏠 Alerta de prueba de Hogar',
  'test.telegram.server.detail': '¡Tu bot de Telegram está configurado y listo para recibir alertas de servidor y Docker!',
  'test.telegram.server.title': '🖥️ Alerta de prueba de Servidor',
  'viewInApp': 'Ver en Vigiarr',
};
