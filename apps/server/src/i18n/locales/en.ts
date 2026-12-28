import type { Messages } from '../types.js';
import { alerts } from './alerts.en.js';
import { activity } from './activity.en.js';
import { notifications } from './notifications.en.js';
import { ai } from './ai.en.js';
import { rules } from './rules.en.js';
import { errors } from './errors.en.js';
import { docker } from './docker.en.js';
import { media } from './media.en.js';
import { server } from './server.en.js';
import { maintenance } from './maintenance.en.js';
import { connections } from './connections.en.js';
import { buttons } from './buttons.en.js';
import { casa } from './casa.en.js';

/** Adds the area prefix to each key: `alerts` + `disk.full` → `alerts.disk.full`. */
export function prefixed<P extends string, T extends Messages>(prefix: P, area: T): { [K in keyof T & string as `${P}.${K}`]: string } {
  return Object.fromEntries(Object.entries(area).map(([k, v]) => [`${prefix}.${k}`, v])) as never;
}

/**
 * Full English catalog = union of the areas. To add an area: create `<area>.en.ts` and `<area>.es.ts`
 * and add ONE line here and another in `es.ts`.
 */
export const en = {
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
