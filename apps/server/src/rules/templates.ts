import type { AutomationRule } from '@vigiarr/shared';
import { ruleToYaml } from '@vigiarr/shared';
import { t } from '../i18n/index.js';

/** Example rules, with their texts in the panel language at call time ({{variables}} and ids stay as they are). */
export const defaultTemplates = (): Array<Omit<AutomationRule, 'createdAt' | 'updatedAt' | 'triggerCount' | 'lastTriggeredAt'>> => [
  {
    id: 'tpl-indoor-motion-arm',
    name: t('rules.templates.indoorArm.name'),
    description: t('rules.templates.indoorArm.description'),
    category: 'seguridad',
    enabled: false,
    cooldownMinutes: 5,
    triggers: [
      {
        domain: 'casa',
        event: 'everyone_left',
      },
    ],
    conditions: [],
    actions: [
      {
        type: 'camera_motion',
        cameraMotion: {
          scope: 'indoor',
          enabled: true,
        },
      },
      {
        type: 'telegram',
        telegram: {
          target: 'casa',
          message: t('rules.templates.indoorArm.telegram'),
        },
      },
    ],
  },
  {
    id: 'tpl-indoor-motion-disarm',
    name: t('rules.templates.indoorDisarm.name'),
    description: t('rules.templates.indoorDisarm.description'),
    category: 'seguridad',
    enabled: false,
    cooldownMinutes: 5,
    triggers: [
      {
        domain: 'casa',
        event: 'someone_home',
      },
    ],
    conditions: [],
    actions: [
      {
        type: 'camera_motion',
        cameraMotion: {
          scope: 'indoor',
          enabled: false,
        },
      },
      {
        type: 'telegram',
        telegram: {
          target: 'casa',
          message: t('rules.templates.indoorDisarm.telegram'),
        },
      },
    ],
  },
  {
    id: 'tpl-intrusion-away',
    name: t('rules.templates.intrusion.name'),
    description: t('rules.templates.intrusion.description'),
    category: 'seguridad',
    enabled: false,
    cooldownMinutes: 10,
    triggers: [
      {
        domain: 'casa',
        event: 'everyone_away',
      },
    ],
    conditions: [
      {
        type: 'presence',
        target: 'everyone_away',
        operator: 'is_true',
      },
    ],
    actions: [
      {
        type: 'alert',
        alert: {
          level: 'critico',
          title: t('rules.templates.intrusion.title'),
          detail: t('rules.templates.intrusion.detail'),
          icon: 'notifications_active',
        },
      },
    ],
  },
  {
    id: 'tpl-garage-auto-close',
    name: t('rules.templates.garage.name'),
    description: t('rules.templates.garage.description'),
    category: 'seguridad',
    enabled: false,
    cooldownMinutes: 15,
    triggers: [
      {
        domain: 'casa',
        event: 'everyone_left',
      },
    ],
    conditions: [],
    actions: [
      {
        type: 'casa_action',
        casa: {
          // Sin dispositivo fijo: cada casa elige el suyo (no se puede activar hasta hacerlo).
          entityId: '',
          action: 'close',
        },
      },
      {
        type: 'alert',
        alert: {
          level: 'aviso',
          title: t('rules.templates.garage.title'),
          detail: t('rules.templates.garage.detail'),
          icon: 'garage',
        },
      },
    ],
  },
  {
    id: 'tpl-disk-defense',
    name: t('rules.templates.disk.name'),
    description: t('rules.templates.disk.description'),
    category: 'servidor',
    enabled: false,
    cooldownMinutes: 30,
    triggers: [
      {
        domain: 'servidor',
        event: 'disk_threshold',
        threshold: 90,
      },
    ],
    conditions: [
      {
        type: 'disk_percent',
        operator: '>=',
        value: 90,
      },
    ],
    actions: [
      {
        type: 'media_pause_torrents',
      },
      {
        type: 'alert',
        alert: {
          level: 'grave',
          title: t('rules.templates.disk.title'),
          detail: t('rules.templates.disk.detail'),
          icon: 'storage',
        },
      },
    ],
  },
  {
    id: 'tpl-media-imported',
    name: t('rules.templates.mediaAdded.name'),
    description: t('rules.templates.mediaAdded.description'),
    category: 'media',
    enabled: false,
    cooldownMinutes: 5,
    triggers: [
      {
        domain: 'media',
        event: 'jellyfin_item_added',
        mediaSource: 'jellyfin',
        mediaType: 'all',
      },
    ],
    conditions: [],
    actions: [
      {
        type: 'alert',
        alert: {
          level: 'info',
          title: t('rules.templates.mediaAdded.title'),
          detail: t('rules.templates.mediaAdded.detail'),
          icon: 'movie',
        },
      },
    ],
  },
  {
    id: 'tpl-media-poster-telegram',
    name: t('rules.templates.poster.name'),
    description: t('rules.templates.poster.description'),
    category: 'media',
    enabled: false,
    cooldownMinutes: 5,
    triggers: [
      {
        domain: 'media',
        event: 'jellyfin_item_added',
        mediaSource: 'jellyfin',
        mediaType: 'all',
      },
    ],
    conditions: [],
    actions: [
      {
        type: 'telegram',
        telegram: {
          // The rating gets its own line: with no rating (empty) it leaves a short line, not a dangling "· ⭐" in the title.
          message: '🎬 {{title}} ({{year}})\n{{sinopsis}}\n⭐ {{nota}}',
          poster: true,
          buttons: [{ label: t('rules.templates.poster.button'), do: { kind: 'link', url: '{{enlace}}' } }],
        },
      },
    ],
  },
  {
    id: 'tpl-docker-autorecover',
    name: t('rules.templates.docker.name'),
    description: t('rules.templates.docker.description'),
    category: 'docker',
    enabled: false,
    cooldownMinutes: 10,
    triggers: [
      {
        domain: 'docker',
        event: 'container_down',
      },
    ],
    conditions: [],
    actions: [
      {
        type: 'docker_restart',
        docker: {
          // The container that went down (never a fixed one).
          containerName: '{{container}}',
          action: 'restart',
        },
      },
      {
        type: 'alert',
        alert: {
          level: 'aviso',
          title: t('rules.templates.docker.title'),
          detail: t('rules.templates.docker.detail'),
          icon: 'restart_alt',
        },
      },
    ],
  },
];

export function getTemplatesWithYaml(): AutomationRule[] {
  const now = Date.now();
  return defaultTemplates().map((tpl) => ({
    ...tpl,
    yaml: ruleToYaml(tpl),
    triggerCount: 0,
    createdAt: now,
    updatedAt: now,
  }));
}
