import { prefixed } from './en.js';
import type { en } from './en.js';
import type { Catalog } from '../types.js';
import { alerts } from './alerts.es.js';
import { activity } from './activity.es.js';
import { notifications } from './notifications.es.js';
import { ai } from './ai.es.js';
import { rules } from './rules.es.js';
import { errors } from './errors.es.js';
import { docker } from './docker.es.js';
import { media } from './media.es.js';
import { server } from './server.es.js';
import { maintenance } from './maintenance.es.js';
import { connections } from './connections.es.js';
import { buttons } from './buttons.es.js';
import { casa } from './casa.es.js';

/** Catálogo completo en español: mismas claves que `en` (tipado con `Catalog`). */
export const es: Catalog<typeof en> = {
  ...prefixed('alerts', alerts),
  ...prefixed('activity', activity),
  ...prefixed('notifications', notifications),
  ...prefixed('ai', ai),
  ...prefixed('rules', rules),
  ...prefixed('errors', errors),
  ...prefixed('docker', docker),
  ...prefixed('media', media),
  ...prefixed('server', server),
  ...prefixed('maintenance', maintenance),
  ...prefixed('connections', connections),
  ...prefixed('buttons', buttons),
  ...prefixed('casa', casa),
};
