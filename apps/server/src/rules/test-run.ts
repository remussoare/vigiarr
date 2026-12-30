import type { AutomationRule, RuleAction } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { buildCatalog } from '../casa/catalog.js';
import { loadOverrides } from '../casa/overrides.js';
import { interpolate, runRuleAction } from './actions.js';
import { t, type MessageKey } from '../i18n/index.js';
import { globalVars, mediaExtraVars, stateLabelEs } from './labels.js';

const labelOf = (type: RuleAction['type']): string => (type in LABEL_TYPES ? t(`rules.test.label.${type}` as MessageKey) : type);
const LABEL_TYPES: Record<RuleAction['type'], true> = {
  alert: true,
  telegram: true,
  ntfy: true,
  casa_action: true,
  camera_motion: true,
  docker_restart: true,
  docker_start: true,
  docker_stop: true,
  media_pause_torrents: true,
  media_resume_torrents: true,
  cleanup_run: true,
  delay: true,
  webhook: true,
  wol_wake: true,
};

export interface TestResult { label: string; ok: boolean; detail: string }

/**
 * "Test": runs the rule's actions now with sample data taken from what exists in the home
 * and the server (the trigger's device, the first disk…). Messages carry "🧪 Prueba ·";
 * the Vigiarr alert is not created, it only shows how it would look.
 */
export async function testRule(deps: AppDeps, rule: AutomationRule): Promise<TestResult[]> {
  const casa = deps.ha ? (() => { try { return buildCatalog(deps.ha!.snapshot(), loadOverrides(deps.db), deps.ha!.status()); } catch { return null; } })() : null;
  const vars = sampleVars(deps, rule, casa);
  // With poster: the most recent Media title, with its real data in the test texts.
  const wantsPoster = rule.actions.some((a) => !!(a.alert?.poster || a.telegram?.poster || a.ntfy?.poster));
  const latest = wantsPoster ? await latestTitle(deps) : null;
  if (latest) Object.assign(vars, { title: latest.title, year: String(latest.year || ''), type: t(latest.type === 'movie' ? 'rules.media.movie' : 'rules.media.series'), source: latest.mediaSource || t('rules.media.sourceDefault'), ...mediaExtraVars(latest) });
  const posterNote = latest ? t('rules.test.poster', { title: latest.title }) : t('rules.test.noPoster');
  const mark = (text: string) => t('rules.test.mark', { text });
  const out: TestResult[] = [];
  for (const action of rule.actions) {
    const label = labelOf(action.type);
    if (action.type === 'alert') {
      const n = action.alert?.buttons?.length ?? 0;
      const extras = [action.alert?.poster ? posterNote : '', action.alert?.camera ? t('rules.test.cameraPhoto') : '', n ? t('rules.test.buttons', { count: n }) : ''].filter(Boolean).join(t('rules.test.and'));
      out.push({ label, ok: true, detail: t('rules.test.wouldLookLike', { title: fill(action.alert?.title ?? '', vars), extras: extras ? t('rules.test.withExtras', { extras }) : '' }) });
      continue;
    }
    if (action.type === 'delay') {
      out.push({ label, ok: true, detail: t('rules.test.delaySkipped', { seconds: action.seconds ?? 1 }) });
      continue;
    }
    // Test messages are distinguishable from real ones.
    const a: RuleAction =
      action.type === 'telegram' && action.telegram ? { ...action, telegram: { ...action.telegram, message: mark(action.telegram.message) } }
      : action.type === 'ntfy' && action.ntfy ? { ...action, ntfy: { ...action.ntfy, title: mark(action.ntfy.title || rule.name) } }
      : action;
    try {
      const notes: string[] = [];
      const wants = !!(a.telegram?.poster || a.ntfy?.poster);
      const ok = await runRuleAction(deps, a, { ruleId: rule.id, ruleName: rule.name, vars, casa, ...(latest?.poster ? { media: { poster: latest.poster } } : {}), report: (n) => notes.push(n) });
      const imagen = wants ? (notes.length ? t('rules.test.posterSkipped', { reason: notes[0] }) : latest ? t('rules.test.withPoster', { poster: posterNote }) : t('rules.test.posterNote', { poster: posterNote })) : '';
      out.push({ label, ok, detail: ok ? t('rules.test.done', { poster: imagen }) : t('rules.test.failedCheck') });
    } catch (e) {
      out.push({ label, ok: false, detail: (e as Error).message || t('rules.test.failed') });
    }
  }
  return out;
}

/** The most recent Media title (the first of "recently added"), if any. */
async function latestTitle(deps: AppDeps) {
  const ov = await deps.mediaService?.getOverview().catch(() => null);
  const item = Array.isArray(ov?.recentlyAdded) ? ov.recentlyAdded.find((i) => i?.id && i.title) : undefined;
  return item ?? null;
}

const fill = (t: string, vars: Record<string, string>) => interpolate(t, vars);

/** Sample data based on the first trigger, so the test texts come out filled in. */
function sampleVars(deps: AppDeps, rule: AutomationRule, casa: ReturnType<typeof buildCatalog> | null): Record<string, string> {
  const now = (deps.clock ?? Date.now)();
  const d = new Date(now);
  const trg = rule.triggers?.[0];
  const v: Record<string, string> = globalVars(rule.name, now);
  if (!trg) return v;
  if (trg.event === 'state_changed' && trg.entityId && casa?.devices[trg.entityId]) {
    const dev = casa.devices[trg.entityId];
    const zone = (casa.floors ?? []).flatMap((f) => f.zones).find((z) => z.id === dev.zone)?.name ?? '';
    Object.assign(v, { device: dev.name, state: dev.state, estado: stateLabelEs(dev, dev.state), zone: dev.zone ?? '', habitación: zone, habitacion: zone, entity_id: dev.id, from: dev.state, estado_anterior: stateLabelEs(dev, dev.state) });
  } else if (trg.event === 'someone_home' || trg.event === 'someone_left') {
    const p = casa?.people.find((x) => x.id === trg.entityId) ?? casa?.people[0];
    v.device = p?.name ?? t('rules.sample.someone');
  } else if (trg.event === 'disk_threshold') {
    const g = deps.monitor?.latest()?.glances;
    const fs = g?.available ? g.snapshot.fs?.[0] : undefined;
    Object.assign(v, { mount: trg.mount ?? fs?.mount ?? '/', percent: String(fs?.percent ?? (trg.threshold ?? 90) + 1), threshold: String(trg.threshold ?? 90) });
  } else if (trg.event === 'numeric_state' && trg.entityId) {
    const st = deps.ha?.snapshot().states[trg.entityId];
    Object.assign(v, { device: String(st?.attributes?.friendly_name ?? trg.entityId), valor: st?.state ?? String(trg.above ?? trg.below ?? 0), unidad: String(st?.attributes?.unit_of_measurement ?? ''), entity_id: trg.entityId });
  } else if (trg.event === 'container_down') {
    Object.assign(v, { container: trg.containerName ?? t('rules.sample.container'), state: 'exited' });
  } else if (trg.event === 'download_failed') {
    Object.assign(v, { title: t('rules.sample.failedTitle'), motivo: t('rules.sample.failedReason'), origen: 'Radarr', por: 'Cleanuparr' });
  } else if (trg.event === 'cleanuparr_removed' || trg.event === 'cleanuparr_cleaned') {
    Object.assign(v, { cantidad: '2', motivo: trg.event === 'cleanuparr_removed' ? t('rules.sample.removedReason') : t('rules.sample.cleanedReason') });
  } else if (trg.event === 'cleanuparr_strikes') {
    Object.assign(v, { cantidad: '3', tipo: t('rules.sample.strikeType') });
  } else if (trg.event === 'cleanuparr_unhealthy') {
    Object.assign(v, { device: 'Radarr', tipo: 'Radarr', error: 'connection refused' });
  } else if (trg.event === 'cleanuparr_job_failed') {
    Object.assign(v, { trabajo: t('rules.sample.job'), cantidad: '2' });
  } else if (trg.domain === 'media') {
    Object.assign(v, { title: t('rules.sample.mediaTitle'), year: String(d.getFullYear()), type: t('rules.media.movie'), source: 'Jellyfin', sinopsis: t('rules.sample.synopsis'), nota: '7.5', enlace: 'https://jellyfin.example/web/#/details?id=prueba' });
  } else if (trg.event === 'camera_detection') {
    const dev = trg.entityId ? casa?.devices[trg.entityId] : undefined;
    Object.assign(v, { camera: dev?.name ?? 'Camera', device: dev?.name ?? 'Camera', kind: trg.detectionKind && trg.detectionKind !== 'any' ? trg.detectionKind : 'person', tipo: trg.detectionKind && trg.detectionKind !== 'any' ? trg.detectionKind : 'person' });
  } else if (trg.event === 'uptime_down' || trg.event === 'uptime_up') {
    Object.assign(v, { monitor: 'Service', device: 'Service', url: 'https://example.com', error: trg.event === 'uptime_down' ? 'Timeout' : '', status: trg.event === 'uptime_down' ? 'down' : 'up' });
  } else if (trg.event === 'interval') {
    v.interval = String(trg.intervalSeconds ?? (trg.intervalMinutes ?? 60) * 60);
  }
  return v;
}
