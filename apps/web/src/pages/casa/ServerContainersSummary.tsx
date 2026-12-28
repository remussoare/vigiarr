import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useServerNowQuery, useContainers } from '../server/useServer';
import { useFormat } from '../../i18n/useFormat';
import { fmtBps, fmtBytes, fmtUptime } from '../../ui/format';
import { hasProblem, stateOf, isRunning, detailHref, liveStats, Ring } from '../server/ContainerBits';
import { DockerIcon } from '../../ui/DockerIcon';
import type { ContainerView } from '../server/types';

/** Comprehensive vertical summary of server and Docker for Home, following monitoring best practices. */
export function ServerContainersSummary() {
  const { t } = useTranslation('home');
  const fmt = useFormat();
  const dec1 = (v: number) => fmt.number(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const serverQ = useServerNowQuery();
  const containersQ = useContainers();

  const server = serverQ.data;
  const glances = server?.glances;
  const s = glances && glances.available ? glances.snapshot : null;

  const contResult = containersQ.data;
  const isDockerOk = contResult && contResult.available;
  const containers: ContainerView[] = isDockerOk ? contResult.containers.filter((c) => c.status !== 'hidden') : [];

  const runningCount = containers.filter(isRunning).length;
  const stoppedCount = containers.filter((c) => c.state === 'exited' || c.state === 'dead' || c.state === 'paused').length;
  const alertCount = containers.filter(hasProblem).length;
  const updatesCount = containers.filter((c) => c.update === 'available').length;

  // Display priority: with alert > highest CPU usage > running > alphabetical
  const displayedContainers = [...containers]
    .sort((a, b) => {
      const probA = hasProblem(a) ? 1 : 0;
      const probB = hasProblem(b) ? 1 : 0;
      if (probB !== probA) return probB - probA;

      const cpuA = liveStats(a)?.cpuPercent ?? 0;
      const cpuB = liveStats(b)?.cpuPercent ?? 0;
      if (Math.abs(cpuB - cpuA) > 0.5) return cpuB - cpuA;

      const runA = isRunning(a) ? 1 : 0;
      const runB = isRunning(b) ? 1 : 0;
      if (runB !== runA) return runB - runA;

      return a.name.localeCompare(b.name);
    })
    .slice(0, 4);

  // Main storage
  const mainFs = s?.fs?.find((f) => f.mount === '/' || f.mount === '/data') ?? s?.fs?.[0];

  // Storage and RAID health
  const raid = server?.raid ?? [];
  const raidBad = raid.find((r) => r.state !== 'correcto');
  const disks = server?.disks ?? [];
  const badDisks = disks.filter((d) => d.hasSmart !== false && d.level !== 'ok');

  return (
    <div className="casa-summary-col" aria-label={t('summary.aria')}>
      {/* ============================================================
          CARD 1: SERVER (Overall health, CPU, RAM, Storage, Network)
          ============================================================ */}
      <section className="c-sum-card" aria-label={t('summary.server.aria')}>
        {/* Header with link to the full detail */}
        <div className="c-sum-hd">
          <Link to="/servidor" className="c-sum-title" title={t('summary.server.goTo')}>
            <span className="ms c-sum-icon" aria-hidden="true">dns</span>
            <b>{t('summary.server.title')}</b>
            <span className="ms c-sum-arrow" aria-hidden="true">chevron_right</span>
          </Link>
          {s ? (
            <span className="c-sum-status-pill ok" title={t('summary.server.uptimeTitle', { uptime: fmtUptime(s.uptimeSeconds) })}>
              <i className="c-dot ok" />
              {fmtUptime(s.uptimeSeconds)}
            </span>
          ) : (
            <span className="c-sum-status-pill">
              <i className="c-dot" />
              {t('summary.server.online')}
            </span>
          )}
        </div>

        {s ? (
          <div className="c-sum-body">
            {/* Micro-telemetry: CPU temperature, live network and storage health */}
            <div className="c-sum-quick-pills">
              {s.temps.cpu != null && (
                <span className={`c-sum-mini-pill ${s.temps.cpu > 75 ? 'warn' : ''}`} title={t('summary.server.cpuTemp', { value: Math.round(s.temps.cpu) })}>
                  <span className="ms" aria-hidden="true">device_thermostat</span>
                  {Math.round(s.temps.cpu)} °C
                </span>
              )}
              {s.net && (
                <span className="c-sum-mini-pill" title={t('summary.server.netTitle', { down: fmtBps(s.net.rxBps), up: fmtBps(s.net.txBps) })}>
                  <span className="ms" aria-hidden="true">swap_vert</span>
                  ↓ {fmtBps(s.net.rxBps)}
                </span>
              )}
              {raidBad ? (
                <span className="c-sum-mini-pill bad" title={`RAID ${raidBad.state}`}>
                  <span className="ms" aria-hidden="true">warning</span>
                  RAID {raidBad.state}
                </span>
              ) : badDisks.length > 0 ? (
                <span className="c-sum-mini-pill warn" title={t('summary.server.smartTitle', { count: badDisks.length })}>
                  <span className="ms" aria-hidden="true">warning</span>
                  {t('summary.server.smartPill', { count: badDisks.length })}
                </span>
              ) : raid.length > 0 ? (
                <span className="c-sum-mini-pill ok" title={t('summary.server.raidOkTitle')}>
                  <span className="ms" aria-hidden="true">verified</span>
                  RAID OK
                </span>
              ) : null}
            </div>

            {/* Critical resource gauges with circular dials (in a single row) */}
            <div className="c-sum-metrics">
              <div className="c-sum-gauges-row">
                {/* CPU dial */}
                <div className="c-sum-gauge-card">
                  <Ring
                    pct={s.cpu.percent}
                    name="CPU"
                    base="var(--acc)"
                    size={46}
                    stroke={4.5}
                    textSize={11}
                  />
                  <div className="c-sum-gauge-info">
                    <div className="c-sum-gauge-title-row">
                      <b className="c-sum-gauge-title">CPU</b>
                      <span className="c-sum-gauge-pct">{Math.round(s.cpu.percent)}%</span>
                    </div>
                    <span className="c-sum-gauge-sub">{t('summary.server.cores', { count: s.cpu.cores })}</span>
                    <span className="c-sum-gauge-sub" title={t('summary.server.loadTitle', { value: s.cpu.load.join(' · ') })}>
                      {t('summary.server.load', { value: dec1(s.cpu.load[0]) })}
                    </span>
                  </div>
                </div>

                {/* RAM dial */}
                <div className="c-sum-gauge-card">
                  <Ring
                    pct={s.mem.percent}
                    name="RAM"
                    base="#7c5cff"
                    size={46}
                    stroke={4.5}
                    textSize={11}
                  />
                  <div className="c-sum-gauge-info">
                    <div className="c-sum-gauge-title-row">
                      <b className="c-sum-gauge-title">RAM</b>
                      <span className="c-sum-gauge-pct">{Math.round(s.mem.percent)}%</span>
                    </div>
                    <span className="c-sum-gauge-sub">{fmtBytes(s.mem.usedBytes)}</span>
                    <span className="c-sum-gauge-sub">{t('summary.server.ofTotal', { total: fmtBytes(s.mem.totalBytes, 0) })}</span>
                  </div>
                </div>
              </div>

              {/* Disk / Root space */}
              {mainFs && (
                <div className="c-sum-fs" title={t('summary.server.mountTitle', { mount: mainFs.mount, device: mainFs.device, used: fmtBytes(mainFs.usedBytes, 0), total: fmtBytes(mainFs.totalBytes, 0) })}>
                  <span className="ms fs-icon" aria-hidden="true">hard_drive</span>
                  <span className="fs-mount">{mainFs.mount}</span>
                  <span className="fs-val">
                    {fmtBytes(mainFs.usedBytes, 0)} / {fmtBytes(mainFs.totalBytes, 0)} ({Math.round(mainFs.percent)} %)
                  </span>
                </div>
              )}
            </div>
          </div>
        ) : glances && !glances.available ? (
          <div className="c-sum-empty">
            <span className="c-sum-empty-text">{t('summary.server.glancesOff')}</span>
            <Link to="/ajustes/conexiones" className="c-sum-empty-lnk">{t('summary.server.configure')}</Link>
          </div>
        ) : (
          <div className="c-sum-loading">{t('summary.server.loading')}</div>
        )}
      </section>

      {/* ============================================================
          CARD 2: DOCKER CONTAINERS (Health, Alerts, Top usage)
          ============================================================ */}
      <section className="c-sum-card" aria-label={t('summary.containers.aria')}>
        {/* Header with link to the full list */}
        <div className="c-sum-hd">
          <Link to="/docker/contenedores" className="c-sum-title" title={t('summary.containers.goTo')}>
            <DockerIcon className="c-sum-icon w-[20px] h-[20px]" />
            <b>{t('summary.containers.title')}</b>
            <span className="ms c-sum-arrow" aria-hidden="true">chevron_right</span>
          </Link>
          {isDockerOk && (
            <span className="c-sum-status-pill ok" title={t('summary.containers.runningTitle', { running: runningCount, total: containers.length })}>
              <i className="c-dot ok" />
              {t('summary.containers.active', { count: runningCount })}
            </span>
          )}
        </div>

        {isDockerOk ? (
          <div className="c-sum-body">
            {/* Status chips and preventive alerts */}
            <div className="c-sum-chips">
              <span className="c-sum-chip run">
                <i className="c-dot ok" /> {t('summary.containers.running', { count: runningCount })}
              </span>
              {stoppedCount > 0 && (
                <span className="c-sum-chip off">
                  <i className="c-dot off" /> {t('summary.containers.stopped', { count: stoppedCount })}
                </span>
              )}
              {alertCount > 0 && (
                <span className="c-sum-chip alert" title={t('summary.containers.alertTitle')}>
                  <i className="c-dot bad" /> {t('summary.containers.alert', { count: alertCount })}
                </span>
              )}
              {updatesCount > 0 && (
                <span className="c-sum-chip update" title={t('summary.containers.updateTitle', { count: updatesCount })}>
                  <span className="ms" aria-hidden="true">arrow_upward</span> {t('summary.containers.updates', { count: updatesCount })}
                </span>
              )}
            </div>

            {/* Container list in a grid identical to CPU and RAM */}
            {displayedContainers.length > 0 && (
              <div className="c-sum-c-grid">
                {displayedContainers.map((c) => (
                  <SummaryContainerCard key={c.id} c={c} />
                ))}
              </div>
            )}
          </div>
        ) : contResult && !contResult.available ? (
          <div className="c-sum-empty">
            <span className="c-sum-empty-text">{t('summary.containers.dockerDown')}</span>
            <span className="c-sub text-xs">{t('summary.containers.checkSocket')}</span>
          </div>
        ) : (
          <div className="c-sum-loading">{t('summary.containers.loading')}</div>
        )}
      </section>
    </div>
  );
}

function SummaryContainerCard({ c }: { c: ContainerView }) {
  const { t } = useTranslation('home');
  const fmt = useFormat();
  const [broken, setBroken] = useState(!c.icon);
  const st = stateOf(c);
  const stats = liveStats(c);
  const hasOom = c.lastExit?.oom;
  const isCrashLoop = c.restartCount > 5 && c.state === 'restarting';

  return (
    <Link
      to={detailHref(c)}
      className="c-sum-c-card"
      title={`${c.name}: ${st.label}`}
    >
      <span className="c-sum-c-icon">
        {!broken && c.icon ? (
          <img
            src={c.icon}
            alt=""
            className="c-icon-img"
            onError={() => setBroken(true)}
          />
        ) : (
          <span className="c-icon-fallback">{c.name.slice(0, 1).toUpperCase()}</span>
        )}
        <i className={`c-dot ${st.tone} c-sum-c-badge`} />
      </span>
      <div className="c-sum-c-info">
        <div className="c-sum-c-title-row">
          <b className="c-sum-c-name truncate" title={c.name}>{c.name}</b>
        </div>
        <span className="c-sum-c-sub">
          {hasOom ? (
            <span className="text-error font-semibold">{t('summary.card.oom')}</span>
          ) : isCrashLoop ? (
            <span className="text-warn font-semibold">{t('summary.card.restarts')}</span>
          ) : stats && stats.cpuPercent > 0.1 ? (
            <span className="c-sum-c-cpu">{t('summary.card.cpu', { value: fmt.number(stats.cpuPercent, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</span>
          ) : st.tone === 'bad' ? (
            <span className="text-error font-semibold">{t('summary.card.error')}</span>
          ) : (
            st.label
          )}
        </span>
        <span className="c-sum-c-sub">
          {stats && stats.memBytes > 0 ? (
            <span className="c-sum-c-mem">{t('summary.card.ram', { value: fmtBytes(stats.memBytes, 0) })}</span>
          ) : c.lastExit && st.tone === 'bad' ? (
            <span className="c-sum-c-mem">{t('summary.card.exitCode', { code: c.lastExit.code })}</span>
          ) : (
            <span className="c-sum-c-mem">{c.state === 'running' ? t('summary.card.active') : t('summary.card.stopped')}</span>
          )}
        </span>
      </div>
    </Link>
  );
}

/** Single-line horizontal pills for Server, Docker and (optionally) Torrents on Home — icon-identified, no redundant labels. */
export function ServerContainersBar({ torrentPill, inline = false }: { torrentPill?: React.ReactNode; inline?: boolean } = {}) {
  const { t } = useTranslation('home');
  const serverQ = useServerNowQuery();
  const containersQ = useContainers();

  const server = serverQ.data;
  const glances = server?.glances;
  const s = glances && glances.available ? glances.snapshot : null;

  const contResult = containersQ.data;
  const isDockerOk = contResult && contResult.available;
  const containers: ContainerView[] = isDockerOk ? contResult.containers.filter((c) => c.status !== 'hidden') : [];

  const runningCount = containers.filter(isRunning).length;
  const stoppedCount = containers.filter((c) => c.state === 'exited' || c.state === 'dead' || c.state === 'paused').length;
  const alertCount = containers.filter(hasProblem).length;
  const updatesCount = containers.filter((c) => c.update === 'available').length;

  const mainFs = s?.fs?.find((f) => f.mount === '/' || f.mount === '/data') ?? s?.fs?.[0];
  const raid = server?.raid ?? [];
  const raidBad = raid.find((r) => r.state !== 'correcto');
  const disks = server?.disks ?? [];
  const badDisks = disks.filter((d) => d.hasSmart !== false && d.level !== 'ok');

  if (!s && !isDockerOk && !torrentPill) return null;

  return (
    <div className={`c-sys-pills${inline ? ' inline' : ''}`} aria-label={t('summary.aria')}>
      {s && (
        <Link to="/servidor" className="c-sys-pill" title={t('summary.server.goTo')} aria-label={t('summary.server.title')}>
          <span className="ms c-sum-icon" aria-hidden="true">dns</span>
          <span className="c-sys-meta">
            CPU {Math.round(s.cpu.percent)}% · RAM {Math.round(s.mem.percent)}%
            {s.temps.cpu != null ? ` · ${Math.round(s.temps.cpu)} °C` : ''}
            {mainFs ? ` · ${mainFs.mount} ${Math.round(mainFs.percent)}%` : ''}
          </span>
          {raidBad ? (
            <span className="c-sum-mini-pill bad">RAID {raidBad.state}</span>
          ) : badDisks.length > 0 ? (
            <span className="c-sum-mini-pill warn">{t('summary.server.smartPill', { count: badDisks.length })}</span>
          ) : raid.length > 0 ? (
            <span className="c-sum-mini-pill ok">RAID OK</span>
          ) : null}
        </Link>
      )}
      {isDockerOk && (
        <Link to="/docker/contenedores" className="c-sys-pill" title={t('summary.containers.goTo')} aria-label={t('summary.containers.title')}>
          <DockerIcon className="c-sum-icon w-[18px] h-[18px]" />
          <span className="c-sys-meta">
            <i className="c-dot ok" style={{ marginRight: 4, verticalAlign: 'middle' }} />
            {runningCount}
            {stoppedCount > 0 ? ` · ${stoppedCount} off` : ''}
          </span>
          {alertCount > 0 && (
            <span className="c-sum-mini-pill bad">
              <i className="c-dot bad" /> {alertCount}
            </span>
          )}
          {updatesCount > 0 && (
            <span className="c-sum-mini-pill warn">
              ↑ {updatesCount}
            </span>
          )}
        </Link>
      )}
      {torrentPill}
    </div>
  );
}
