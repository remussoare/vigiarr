import type { AlertItem, AlertLevel, NtfyConfig } from '@vigiarr/shared';
import { t as tr } from '../i18n/index.js';

const PRIORITY_MAP: Record<AlertLevel, number> = {
  critico: 5, // urgent
  grave: 4,    // high
  aviso: 3,    // default
  info: 2,     // low
};

export function tagsForAlert(alert: AlertItem): string[] {
  const tags: string[] = [];

  if (alert.level === 'critico') {
    tags.push('rotating_light');
  } else if (alert.level === 'grave') {
    tags.push('warning');
  } else if (alert.level === 'aviso') {
    tags.push('bell');
  } else {
    tags.push('information_source');
  }

  // Specific tags depending on the source and id
  if (alert.id.includes('moisture') || alert.id.includes('fuga')) {
    tags.push('droplet');
  } else if (alert.id.includes('smoke') || alert.id.includes('humo') || alert.id.includes('fire')) {
    tags.push('fire');
  } else if (alert.id.includes('gas') || alert.id.includes('carbon_monoxide')) {
    tags.push('biohazard');
  } else if (alert.source === 'servidor' || alert.id.includes('raid') || alert.id.includes('disk') || alert.id.includes('smart')) {
    tags.push('floppy_disk');
  } else if (alert.source === 'docker') {
    tags.push('whale');
  } else if (alert.source === 'media') {
    tags.push('film_frames');
  }

  return tags;
}

export async function sendNtfy(
  config: NtfyConfig,
  alert: AlertItem,
  opts: { topic?: string; publicUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const topic = opts.topic?.trim() || config.topic?.trim();
  if (!config.enabled || !config.url || !topic) {
    return { ok: false, error: 'ntfy_not_configured' };
  }

  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const baseUrl = config.url.replace(/\/+$/, '');
  const targetUrl = baseUrl;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (config.token?.trim()) {
    const t = config.token.trim();
    headers['Authorization'] = t.startsWith('Basic ') || t.startsWith('Bearer ') ? t : `Bearer ${t}`;
  }

  const isCasaEmergency = alert.source === 'casa' && alert.level === 'critico';
  const priority = isCasaEmergency ? 5 : PRIORITY_MAP[alert.level] ?? 3;

  const body: Record<string, any> = {
    topic,
    title: isCasaEmergency ? `🚨 [${tr('notifications.emergency')}] ${alert.title}` : alert.title,
    message: alert.detail,
    priority,
    tags: tagsForAlert(alert),
  };

  // Direct link if a public URL is available
  if (alert.href && opts.publicUrl) {
    const fullHref = `${opts.publicUrl.replace(/\/+$/, '')}${alert.href.startsWith('/') ? alert.href : `/${alert.href}`}`;
    body.click = fullHref;
    body.actions = [
      {
        action: 'view',
        label: alert.actionLabel || tr('notifications.viewInApp'),
        url: fullHref,
      },
    ];
  }

  try {
    const res = await fetchFn(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: errText || `HTTP ${res.status}` };
    }

    return { ok: true, status: res.status };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function sendNtfyResolution(
  config: NtfyConfig,
  alert: AlertItem,
  opts: { topic?: string; publicUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const topic = opts.topic?.trim() || config.topic?.trim();
  if (!config.enabled || !config.url || !topic) {
    return { ok: false, error: 'ntfy_not_configured' };
  }

  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const baseUrl = config.url.replace(/\/+$/, '');

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (config.token?.trim()) {
    const t = config.token.trim();
    headers['Authorization'] = t.startsWith('Basic ') || t.startsWith('Bearer ') ? t : `Bearer ${t}`;
  }

  const body: Record<string, any> = {
    topic,
    title: `✅ ${tr('notifications.resolved.title', { title: alert.title })}`,
    message: tr('notifications.resolved.detail'),
    priority: 2,
    tags: ['white_check_mark'],
  };

  try {
    const res = await fetchFn(baseUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });

    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function testNtfy(
  config: NtfyConfig,
  opts: { topic?: string; target?: 'casa' | 'server'; publicUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const isCasa = opts.target === 'casa';
  const targetTopic = opts.topic || (isCasa && config.casaTopic?.trim() ? config.casaTopic.trim() : config.topic);
  const dummyAlert: AlertItem = {
    id: isCasa ? 'test-ntfy-casa' : 'test-ntfy-server',
    level: 'aviso',
    source: isCasa ? 'casa' : 'servidor',
    title: tr(isCasa ? 'notifications.test.ntfy.home.title' : 'notifications.test.ntfy.server.title'),
    detail: tr(isCasa ? 'notifications.test.ntfy.home.detail' : 'notifications.test.ntfy.server.detail'),
    timestamp: Date.now(),
    icon: isCasa ? 'home' : 'dns',
    href: '/avisos',
    actionLabel: tr('notifications.test.openAlerts'),
  };

  return sendNtfy(
    { ...config, enabled: true },
    dummyAlert,
    { ...opts, topic: targetTopic },
  );
}

