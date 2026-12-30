import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { motion } from 'motion/react';
import { api } from '../../api';
import type { CasaState, Device } from './types';

export const camName = (n: string) => n.replace(/^(c[aá]mara|camera)\s+/i, '').replace(/^./, (c) => c.toUpperCase());

/** Refreshes every `ms` only while the tab is visible and `enabled` is true. */
export function useTick(ms: number, enabled = true): number {
  const [t, setT] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') setT(Date.now());
    }, ms);
    const vis = () => document.visibilityState === 'visible' && setT(Date.now());
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [ms, enabled]);
  return t;
}

const MOTION_ICONS: Record<string, string> = {
  person: 'person',
  vehicle: 'directions_car',
  line: 'border_horizontal',
  intrusion: 'gpp_maybe',
  tamper: 'videocam_off',
  motion: 'directions_run',
};

export function CamTile({ d, state, ts, live = false, onClick }: { d: Device; state: CasaState; ts: number; live?: boolean; onClick?: () => void }) {
  const { t } = useTranslation('casa');
  const moving = Boolean(d.attrs.motion) || (d.attrs.motionSensor ? state.devices[d.attrs.motionSensor]?.state === 'on' : false);
  const motionKind = d.attrs.motionKind ?? 'motion';
  const motionIcon = MOTION_ICONS[motionKind] ?? 'directions_run';
  const motionLabel = motionKind === 'motion' ? t('cameras.motion') : t(`cameras.detection.${motionKind}`);
  const imgRef = useRef<HTMLImageElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [broken, setBroken] = useState(false);
  const [mseFailed, setMseFailed] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [visible, setVisible] = useState(() => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'));
  const posterRef = useRef(`/api/casa/camera/${encodeURIComponent(d.id)}.jpg?t=${Date.now()}`);

  useEffect(() => {
    setMseFailed(false);
    setFallback(false);
    setBroken(false);
    posterRef.current = `/api/casa/camera/${encodeURIComponent(d.id)}.jpg?t=${Date.now()}`;
  }, [d.id, live]);

  useEffect(() => {
    if (!live) return;
    const onVis = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [live]);

  useEffect(() => {
    return () => {
      if (imgRef.current) imgRef.current.src = '';
    };
  }, []);

  const isOnvif = d.attrs.source === 'onvif' || d.id.startsWith('onvif:');
  const useMse = isOnvif && live && visible && !mseFailed;
  const useMjpeg = live && !useMse && !fallback && visible;
  const src = useMjpeg
    ? `/api/casa/camera/${encodeURIComponent(d.id)}/stream${isOnvif ? '?sub=1' : ''}`
    : `/api/casa/camera/${encodeURIComponent(d.id)}.jpg?t=${ts}`;

  useGo2RtcMse(
    videoRef,
    `/api/ws/camera/${encodeURIComponent(d.id)}?sub=1`,
    useMse,
    () => setMseFailed(true),
  );

  useEffect(() => {
    setBroken(false);
  }, [src]);

  const img = (
    <div className="img">
      {useMse ? (
        <video
          ref={videoRef}
          poster={posterRef.current}
          autoPlay
          playsInline
          muted
        />
      ) : (
        !broken && (
          <img
            ref={imgRef}
            src={src}
            alt=""
            loading={useMjpeg ? 'eager' : 'lazy'}
            onError={(e) => {
              if (!e.currentTarget.getAttribute('src')) return;
              if (useMjpeg) setFallback(true);
              else setBroken(true);
            }}
            onLoad={() => setBroken(false)}
          />
        )
      )}
      <span className="ms" aria-hidden="true" style={broken && !useMse ? { display: 'grid' } : undefined}>videocam</span>
    </div>
  );
  const recording = Boolean(d.attrs.recording);
  return (
    <figure className="cam">
      {onClick ? <button type="button" className="cambtn" onClick={onClick} aria-label={t('cameras.viewBig', { name: camName(d.name) })}>{img}</button> : img}
      <figcaption><i className="live" />{camName(d.name)}</figcaption>
      {recording && (
        <span
          aria-label={t('cameras.recording')}
          className="pointer-events-none absolute top-2 left-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-600/90 text-white text-[10px] font-bold tracking-wider uppercase shadow"
        >
          <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
          {t('cameras.recording')}
        </span>
      )}
      {moving && <span className="mv" title={motionLabel}><span className="ms" aria-hidden="true">{motionIcon}</span></span>}
    </figure>
  );
}

/** Sorts cameras according to the saved `casaCameraOrder` (unlisted cameras follow in original order). */
export function sortCameras(cams: Device[], order?: string[]): Device[] {
  if (!order || order.length === 0) return cams;
  const idx = new Map(order.map((id, i) => [id, i]));
  return [...cams].sort((a, b) => {
    const ia = idx.has(a.id) ? idx.get(a.id)! : Number.MAX_SAFE_INTEGER;
    const ib = idx.has(b.id) ? idx.get(b.id)! : Number.MAX_SAFE_INTEGER;
    return ia - ib;
  });
}

function useCameraSettings() {
  return useQuery({
    queryKey: ['ui-defaults'],
    queryFn: () =>
      api<{
        casaCameraOrder?: string[];
        casaCamerasLimit?: number;
        casaCameraLiveHome?: boolean;
        casaCameraMobileLayout?: 'grid' | 'row';
      }>('/ui-defaults'),
    staleTime: 60_000,
    retry: false,
  }).data;
}

type Filter = 'todas' | 'exterior' | 'interior';
export function useCameras(state: CasaState, filter: Filter): Device[] {
  const settings = useCameraSettings();
  // Outdoor = zones of the floors marked as outdoor in Settings › Home.
  const outdoorZone = new Map(state.floors.flatMap((f) => f.zones.map((z) => [z.id, f.outdoor] as const)));
  const filtered = Object.values(state.devices)
    .filter((d) => d.kind === 'camera')
    .filter((d) => {
      if (filter === 'todas') return true;
      const isOut = d.attrs.outdoor === true || outdoorZone.get(d.zone ?? '') === true;
      return isOut === (filter === 'exterior');
    });
  return sortCameras(filtered, settings?.casaCameraOrder);
}

export function CameraFilter({ value, onChange }: { value: Filter; onChange: (f: Filter) => void }) {
  const { t } = useTranslation('casa');
  return (
    <div className="seg" role="tablist" aria-label={t('cameras.filterAria')}>
      {(['todas', 'exterior', 'interior'] as const).map((f) => (
        <button key={f} type="button" role="tab" aria-selected={value === f} className={value === f ? 'on' : ''} onClick={() => onChange(f)}>
          {t(`cameras.filter.${f}`)}
        </button>
      ))}
    </div>
  );
}

const MSE_CODECS = [
  'avc1.640029', // H.264 high 4.1
  'avc1.64002A', // H.264 high 4.2
  'avc1.640033', // H.264 high 5.1
  'hvc1.1.6.L153.B0', // H.265
  'mp4a.40.2', // AAC LC
  'mp4a.40.5', // AAC HE
  'flac',
  'opus',
];

function supportedMseCodecs(): string {
  const MS = typeof window !== 'undefined' ? (window.MediaSource ?? (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource) : undefined;
  if (!MS || typeof MS.isTypeSupported !== 'function') return '';
  return MSE_CODECS.filter((c) => MS.isTypeSupported(`video/mp4; codecs="${c}"`)).join(',');
}

/** Streams low-latency fMP4 from go2rtc over WebSocket MSE (instant start, works through HTTPS/Cloudflare Tunnel). */
function useGo2RtcMse(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  wsPath: string,
  enabled: boolean,
  onFallback: () => void,
) {
  useEffect(() => {
    if (!enabled) return;
    const video = videoRef.current;
    const MS = typeof window !== 'undefined' ? (window.MediaSource ?? (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource) : undefined;
    const codecs = supportedMseCodecs();
    if (!video || !MS || !codecs) {
      onFallback();
      return;
    }

    let closed = false;
    let ws: WebSocket | null = null;
    let sb: SourceBuffer | null = null;
    const queue: Uint8Array[] = [];
    let gotFirstChunk = false;

    const ms = new MS();
    // Required by Safari's ManagedMediaSource or `sourceopen` never fires!
    if ('disableRemotePlayback' in video) {
      (video as HTMLVideoElement & { disableRemotePlayback: boolean }).disableRemotePlayback = true;
    }

    const flush = () => {
      if (!sb || sb.updating || queue.length === 0 || ms.readyState !== 'open') return;
      const chunk = queue.shift()!;
      try {
        sb.appendBuffer(chunk as BufferSource);
      } catch {
        queue.length = 0;
      }
    };

    const failTimer = setTimeout(() => {
      if (!closed && !gotFirstChunk) onFallback();
    }, 3000);

    ms.addEventListener('sourceopen', () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}${wsPath}`);
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        ws?.send(JSON.stringify({ type: 'mse', value: codecs }));
      };
      ws.onmessage = (ev) => {
        if (closed) return;
        if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data) as { type?: string; value?: string };
            if (msg.type === 'mse' && msg.value && !sb && ms.readyState === 'open') {
              sb = ms.addSourceBuffer(msg.value);
              sb.mode = 'segments';
              sb.addEventListener('updateend', () => {
                // Keep buffer small & snapped to live edge
                if (sb && !sb.updating && video.buffered.length > 0) {
                  const end = video.buffered.end(video.buffered.length - 1);
                  const start = video.buffered.start(0);
                  if (end - video.currentTime > 1.8) video.currentTime = Math.max(start, end - 0.15);
                  if (end - start > 15) {
                    try {
                      sb.remove(start, end - 5);
                      return;
                    } catch {
                      /* ignore */
                    }
                  }
                }
                flush();
              });
              flush();
            } else if (msg.type === 'error') {
              onFallback();
            }
          } catch {
            /* ignore */
          }
        } else if (ev.data instanceof ArrayBuffer) {
          gotFirstChunk = true;
          clearTimeout(failTimer);
          queue.push(new Uint8Array(ev.data));
          if (queue.length > 30) queue.splice(0, queue.length - 10);
          flush();
          if (video.paused) void video.play().catch(() => undefined);
        }
      };
      ws.onerror = () => {
        if (!closed && !gotFirstChunk) onFallback();
      };
      ws.onclose = () => {
        if (!closed && !gotFirstChunk) onFallback();
      };
    });

    const objUrl = URL.createObjectURL(ms);
    video.src = objUrl;

    return () => {
      closed = true;
      clearTimeout(failTimer);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      try {
        if (ms.readyState === 'open') ms.endOfStream();
      } catch {
        /* ignore */
      }
      URL.revokeObjectURL(objUrl);
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [wsPath, enabled]);
}

/** A large camera: low-latency go2rtc MSE WebSocket for ONVIF cameras (with MP4/MJPEG/snapshot fallback), or live MJPEG for HA cameras. Includes ONVIF PTZ controls when supported. */
export function BigCam({ d, state, onClose }: { d: Device; state: CasaState; onClose: () => void }) {
  const { t } = useTranslation('casa');
  const qc = useQueryClient();
  const ref = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const isOnvif = d.attrs.source === 'onvif' || d.id.startsWith('onvif:');
  const hasPtz = Boolean(d.attrs.ptz);
  const [mode, setMode] = useState<'mse' | 'mp4' | 'mjpeg' | 'snap'>(isOnvif ? 'mse' : 'mjpeg');
  const [subStream, setSubStream] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [muted, setMuted] = useState(true);
  const [nativeFs, setNativeFs] = useState(false);
  const [pseudoFs, setPseudoFs] = useState(false);
  const isFullscreen = nativeFs || pseudoFs;
  const [visible, setVisible] = useState(() => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'));
  const ts = useTick(2000, mode === 'snap');
  const posterRef = useRef(`/api/casa/camera/${encodeURIComponent(d.id)}.jpg?t=${Date.now()}`);

  const [zoomFailed, setZoomFailed] = useState(false);
  const [showRecordings, setShowRecordings] = useState(false);
  const [activeClip, setActiveClip] = useState<{ token: string; start: string; end: string } | null>(null);
  const [talking, setTalking] = useState(false);
  const talkCleanupRef = useRef<(() => void) | null>(null);
  const talkSessionRef = useRef(0);

  const presetsQ = useQuery({
    queryKey: ['casa', 'ptz', 'presets', d.id],
    queryFn: () =>
      api<{
        presets: Array<{ token: string; name: string }>;
        zoomSupported?: boolean;
      }>(`/casa/camera/${encodeURIComponent(d.id)}/ptz/presets`),
    enabled: hasPtz,
    staleTime: 60_000,
  });
  const imagingQ = useQuery({
    queryKey: ['casa', 'imaging', d.id],
    queryFn: () => api<{ supported: boolean; irMode: 'AUTO' | 'ON' | 'OFF' | null }>(`/casa/camera/${encodeURIComponent(d.id)}/imaging`),
    enabled: isOnvif,
    staleTime: 30_000,
  });
  const recordingsQ = useQuery({
    queryKey: ['casa', 'recordings', d.id],
    queryFn: () =>
      api<{
        supported: boolean;
        summary: { from: string | null; until: string | null; count: number } | null;
        clips: Array<{ token: string; start: string; end: string; source?: string }>;
      }>(`/casa/camera/${encodeURIComponent(d.id)}/recordings`),
    enabled: isOnvif,
    staleTime: 60_000,
  });
  const showZoom = presetsQ.data?.zoomSupported === true && !zoomFailed;
  const canTalk = isOnvif && typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia) && typeof RTCPeerConnection !== 'undefined';

  useEffect(() => {
    setMode(isOnvif ? 'mse' : 'mjpeg');
    setZoomFailed(false);
    setShowRecordings(false);
    setActiveClip(null);
    posterRef.current = `/api/casa/camera/${encodeURIComponent(d.id)}.jpg?t=${Date.now()}`;
  }, [d.id, isOnvif]);

  useEffect(() => {
    return () => {
      talkSessionRef.current += 1;
      talkCleanupRef.current?.();
      talkCleanupRef.current = null;
    };
  }, [d.id]);

  const stopTalk = () => {
    talkSessionRef.current += 1;
    talkCleanupRef.current?.();
    talkCleanupRef.current = null;
    setTalking(false);
  };

  const toggleTalk = async () => {
    if (talking) {
      stopTalk();
      return;
    }
    const session = ++talkSessionRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (talkSessionRef.current !== session) {
        for (const tr of stream.getTracks()) tr.stop();
        return;
      }
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      for (const track of stream.getAudioTracks()) {
        pc.addTrack(track, stream);
      }
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/api/ws/camera/${encodeURIComponent(d.id)}`);

      const cleanup = () => {
        for (const tr of stream.getTracks()) tr.stop();
        try {
          pc.close();
        } catch {
          /* ignore */
        }
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      };
      talkCleanupRef.current = cleanup;
      setTalking(true);

      pc.onicecandidate = (ev) => {
        if (ev.candidate && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'webrtc/candidate', value: ev.candidate.candidate }));
        }
      };

      ws.onopen = async () => {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          ws.send(JSON.stringify({ type: 'webrtc/offer', value: offer.sdp }));
        } catch {
          stopTalk();
        }
      };
      ws.onmessage = async (ev) => {
        if (typeof ev.data !== 'string') return;
        try {
          const msg = JSON.parse(ev.data) as { type?: string; value?: string };
          if (msg.type === 'webrtc/answer' && msg.value) {
            await pc.setRemoteDescription({ type: 'answer', sdp: msg.value });
          } else if (msg.type === 'webrtc/candidate' && msg.value) {
            await pc.addIceCandidate({ candidate: msg.value, sdpMid: '0' });
          } else if (msg.type === 'error') {
            stopTalk();
          }
        } catch {
          /* ignore */
        }
      };
      ws.onerror = () => stopTalk();
      ws.onclose = () => {
        if (talkCleanupRef.current === cleanup) stopTalk();
      };
    } catch {
      stopTalk();
    }
  };

  const cycleIrMode = async () => {
    const cur = imagingQ.data?.irMode ?? 'AUTO';
    const next: 'AUTO' | 'ON' | 'OFF' = cur === 'AUTO' ? 'ON' : cur === 'ON' ? 'OFF' : 'AUTO';
    qc.setQueryData(['casa', 'imaging', d.id], { supported: true, irMode: next });
    try {
      await api(`/casa/camera/${encodeURIComponent(d.id)}/imaging`, { method: 'POST', json: { irMode: next } });
    } catch {
      void qc.invalidateQueries({ queryKey: ['casa', 'imaging', d.id] });
    }
  };

  const downloadSnapshot = async () => {
    const safeName = camName(d.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'camera';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `${safeName}-${stamp}.jpg`;

    const triggerDownload = (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    const video = videoRef.current;
    if (video && video.videoWidth > 0 && video.videoHeight > 0) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
          if (blob) {
            triggerDownload(blob);
            return;
          }
        }
      } catch {
        /* fallback to server snapshot */
      }
    }

    try {
      const res = await fetch(`/api/casa/camera/${encodeURIComponent(d.id)}.jpg?t=${Date.now()}`, { credentials: 'same-origin' });
      if (res.ok) triggerDownload(await res.blob());
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    const onVis = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      const fsEl = document.fullscreenElement ?? (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement ?? null;
      setNativeFs(Boolean(fsEl && stageRef.current && (fsEl === stageRef.current || stageRef.current.contains(fsEl))));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  const toggleFullscreen = async () => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      try {
        if (doc.exitFullscreen) await doc.exitFullscreen();
        else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
      } catch {
        /* ignore */
      }
      setNativeFs(false);
      return;
    }
    if (pseudoFs) {
      setPseudoFs(false);
      return;
    }
    const el = stageRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    if (el) {
      try {
        if (typeof el.requestFullscreen === 'function') {
          await el.requestFullscreen();
          return;
        }
        if (typeof el.webkitRequestFullscreen === 'function') {
          await el.webkitRequestFullscreen();
          return;
        }
      } catch {
        /* fall through to iOS / CSS fullscreen */
      }
    }
    const vid = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (vid && typeof vid.webkitEnterFullscreen === 'function') {
      try {
        vid.webkitEnterFullscreen();
        return;
      } catch {
        /* fall through to CSS fullscreen */
      }
    }
    setPseudoFs(true);
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const opener = document.activeElement as HTMLElement | null;
    if (typeof el.showModal === 'function') {
      if (!el.open) el.showModal();
    } else el.setAttribute('open', '');
    return () => {
      if (imgRef.current) imgRef.current.src = '';
      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.removeAttribute('src');
        videoRef.current.load();
      }
      if (typeof el.close === 'function' && el.open) el.close();
      opener?.focus?.();
    };
  }, []);

  const subQuery = subStream ? '?sub=1' : '';
  useGo2RtcMse(
    videoRef,
    `/api/ws/camera/${encodeURIComponent(d.id)}${subQuery}`,
    mode === 'mse' && visible && !activeClip,
    () => setMode('mp4'),
  );

  const ptzMovingRef = useRef(false);
  const ptzStartAtRef = useRef(0);
  const ptzMovePromiseRef = useRef<Promise<unknown> | null>(null);

  const sendPtz = (body: { action: 'move' | 'stop'; pan?: number; tilt?: number; zoom?: number }) => {
    return api(`/casa/camera/${encodeURIComponent(d.id)}/ptz`, { method: 'POST', json: body })
      .then(() => ({ ok: true as const, detail: undefined as string | undefined }))
      .catch((err: { detail?: string; message?: string }) => {
        if (body.action === 'move' && body.zoom) setZoomFailed(true);
        return { ok: false as const, detail: err?.detail || err?.message };
      });
  };

  const startPtzMove = (vec: { pan?: number; tilt?: number; zoom?: number }) => {
    ptzMovingRef.current = true;
    ptzStartAtRef.current = Date.now();
    ptzMovePromiseRef.current = sendPtz({ action: 'move', ...vec });
  };

  const stopPtzMove = () => {
    if (!ptzMovingRef.current) return;
    ptzMovingRef.current = false;
    const elapsed = Date.now() - ptzStartAtRef.current;
    const waitMs = Math.max(0, 320 - elapsed);
    const prev = ptzMovePromiseRef.current;
    void (async () => {
      await prev;
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      if (!ptzMovingRef.current) await sendPtz({ action: 'stop' });
    })();
  };

  const live = mode !== 'snap';
  const imgSrc = mode === 'mjpeg' && visible
    ? `/api/casa/camera/${encodeURIComponent(d.id)}/stream${subQuery}`
    : `/api/casa/camera/${encodeURIComponent(d.id)}.jpg?t=${ts}`;
  const mp4Src = `/api/casa/camera/${encodeURIComponent(d.id)}/mp4${subQuery}`;
  const moving = Boolean(d.attrs.motion) || (d.attrs.motionSensor ? state.devices[d.attrs.motionSensor]?.state === 'on' : false);
  const motionKind = d.attrs.motionKind ?? 'motion';
  const motionText = motionKind === 'motion' ? t('cameras.motionDetected') : t(`cameras.detection.${motionKind}`);
  const subText = moving
    ? live
      ? `${motionText} · ${t('cameras.live')}`
      : motionText
    : live
      ? t('cameras.live')
      : t('cameras.refreshes');

  const ptzBtn = (icon: string, label: string, vec: { pan?: number; tilt?: number; zoom?: number }) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="ib sm select-none"
      onPointerDown={(e) => {
        e.preventDefault();
        startPtzMove(vec);
      }}
      onPointerUp={stopPtzMove}
      onPointerLeave={stopPtzMove}
      onPointerCancel={stopPtzMove}
    >
      <span className="ms" aria-hidden="true">{icon}</span>
    </button>
  );

  return (
    <dialog
      ref={ref}
      className="casa casa-dlg"
      aria-label={camName(d.name)}
      onCancel={(e) => {
        e.preventDefault();
        if (pseudoFs) {
          setPseudoFs(false);
        } else {
          onClose();
        }
      }}
      onClick={(e) => e.target === e.currentTarget && !isFullscreen && onClose()}
    >
      <motion.div
        className="dlg"
        initial={{ opacity: 0, y: 6, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
        style={pseudoFs ? { transform: 'none' } : undefined}
      >
        <div className="dh cam-dh flex-wrap sm:flex-nowrap">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <span className="ms ri" aria-hidden="true">videocam</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="truncate">{camName(d.name)}</h2>
                {Boolean(d.attrs.recording) && (
                  <span
                    aria-label={t('cameras.recording')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold tracking-wider uppercase shrink-0"
                  >
                    <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                    {t('cameras.recording')}
                  </span>
                )}
              </div>
              <p className="inline-flex items-center gap-1.5 truncate max-w-full">
                {live && <span aria-hidden="true" className="inline-block w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0" />}
                <span className="truncate">{subText}</span>
              </p>
            </div>
          </div>
          <button type="button" className="ib x order-2 sm:order-3" aria-label={t('cameras.close')} onClick={onClose}><span className="ms" aria-hidden="true">close</span></button>
          <div className="cam-dh-acts order-3 sm:order-2 w-full sm:w-auto flex items-center gap-1.5 flex-wrap">
            {isOnvif && imagingQ.data?.supported && (
              <button
                type="button"
                className="ib"
                onClick={() => void cycleIrMode()}
                aria-label={
                  imagingQ.data.irMode === 'ON'
                    ? t('cameras.ir.day')
                    : imagingQ.data.irMode === 'OFF'
                      ? t('cameras.ir.night')
                      : t('cameras.ir.auto')
                }
                title={
                  imagingQ.data.irMode === 'ON'
                    ? t('cameras.ir.day')
                    : imagingQ.data.irMode === 'OFF'
                      ? t('cameras.ir.night')
                      : t('cameras.ir.auto')
                }
              >
                <span className="ms" aria-hidden="true">
                  {imagingQ.data.irMode === 'ON' ? 'light_mode' : imagingQ.data.irMode === 'OFF' ? 'dark_mode' : 'hdr_auto'}
                </span>
              </button>
            )}
            {canTalk && (
              <button
                type="button"
                className={`ib${talking ? ' !bg-red-500/20 !text-red-500 !border-red-500/40 animate-pulse' : ''}`}
                aria-label={talking ? t('cameras.talkStop') : t('cameras.talkStart')}
                title={talking ? t('cameras.talkStop') : t('cameras.talkStart')}
                onClick={() => void toggleTalk()}
              >
                <span className="ms" aria-hidden="true">{talking ? 'mic' : 'mic_off'}</span>
              </button>
            )}
            {isOnvif && (
              <button
                type="button"
                className="ib text-[11px] font-bold px-2 !w-auto"
                onClick={() => {
                  setSubStream((s) => !s);
                  setMode('mse');
                }}
                title={subStream ? 'SD' : 'HD'}
              >
                {subStream ? 'SD' : 'HD'}
              </button>
            )}
            {(mode === 'mse' || mode === 'mp4') && (
              <button
                type="button"
                className="ib"
                aria-label={muted ? t('cameras.unmute') : t('cameras.mute')}
                title={muted ? t('cameras.unmute') : t('cameras.mute')}
                onClick={() => setMuted((m) => !m)}
              >
                <span className="ms" aria-hidden="true">{muted ? 'volume_off' : 'volume_up'}</span>
              </button>
            )}
            {isOnvif && recordingsQ.data?.supported && (
              <button
                type="button"
                className={`ib${showRecordings ? ' !bg-[var(--s3)] !text-[var(--ink)]' : ''}`}
                aria-label={t('cameras.recordings.title')}
                title={t('cameras.recordings.title')}
                onClick={() => setShowRecordings((v) => !v)}
              >
                <span className="ms" aria-hidden="true">video_library</span>
              </button>
            )}
            <button
              type="button"
              className="ib"
              aria-label={t('cameras.snapshot')}
              title={t('cameras.snapshot')}
              onClick={() => void downloadSnapshot()}
            >
              <span className="ms" aria-hidden="true">photo_camera</span>
            </button>
            <button
              type="button"
              className="ib"
              aria-label={isFullscreen ? t('cameras.exitFullscreen') : t('cameras.fullscreen')}
              title={isFullscreen ? t('cameras.exitFullscreen') : t('cameras.fullscreen')}
              onClick={() => void toggleFullscreen()}
            >
              <span className="ms" aria-hidden="true">{isFullscreen ? 'fullscreen_exit' : 'fullscreen'}</span>
            </button>
          </div>
        </div>
        <div className="cam" style={{ marginTop: 14 }}>
          <div
            ref={stageRef}
            className={`img${pseudoFs ? ' is-fs' : ''}`}
            onDoubleClick={() => void toggleFullscreen()}
          >
            {isFullscreen && (
              <div className="absolute top-3 inset-x-3 z-20 flex items-center justify-between gap-2 pointer-events-none">
                <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/60 text-white text-xs font-semibold backdrop-blur-xs">
                  {live && <span aria-hidden="true" className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />}
                  {camName(d.name)}
                </span>
                <div className="flex items-center gap-1.5 pointer-events-auto">
                  {isOnvif && (
                    <button
                      type="button"
                      className="h-9 px-2.5 rounded-full bg-black/60 hover:bg-black/80 text-white text-[11px] font-bold backdrop-blur-xs transition-colors"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSubStream((s) => !s);
                        setMode('mse');
                      }}
                      title={subStream ? 'SD' : 'HD'}
                    >
                      {subStream ? 'SD' : 'HD'}
                    </button>
                  )}
                  {(mode === 'mse' || mode === 'mp4') && (
                    <button
                      type="button"
                      className="w-9 h-9 grid place-items-center rounded-full bg-black/60 hover:bg-black/80 text-white backdrop-blur-xs transition-colors"
                      aria-label={muted ? t('cameras.unmute') : t('cameras.mute')}
                      title={muted ? t('cameras.unmute') : t('cameras.mute')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMuted((m) => !m);
                      }}
                    >
                      <span className="ms text-[18px]" aria-hidden="true">{muted ? 'volume_off' : 'volume_up'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="w-9 h-9 grid place-items-center rounded-full bg-black/60 hover:bg-black/80 text-white backdrop-blur-xs transition-colors"
                    aria-label={t('cameras.snapshot')}
                    title={t('cameras.snapshot')}
                    onClick={(e) => {
                      e.stopPropagation();
                      void downloadSnapshot();
                    }}
                  >
                    <span className="ms text-[18px]" aria-hidden="true">photo_camera</span>
                  </button>
                  <button
                    type="button"
                    className="w-9 h-9 grid place-items-center rounded-full bg-black/60 hover:bg-black/80 text-white backdrop-blur-xs transition-colors"
                    aria-label={t('cameras.exitFullscreen')}
                    title={t('cameras.exitFullscreen')}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleFullscreen();
                    }}
                  >
                    <span className="ms text-[18px]" aria-hidden="true">fullscreen_exit</span>
                  </button>
                </div>
              </div>
            )}
            {activeClip ? (
              <video
                key={`${activeClip.token}-${activeClip.start}`}
                src={`/api/casa/camera/${encodeURIComponent(d.id)}/recordings/stream?token=${encodeURIComponent(activeClip.token)}&start=${encodeURIComponent(activeClip.start)}&end=${encodeURIComponent(activeClip.end)}`}
                controls
                autoPlay
                playsInline
                className="w-full h-full object-contain bg-black"
              />
            ) : (mode === 'mse' || mode === 'mp4') && visible ? (
              <>
                <img
                  src={posterRef.current}
                  alt=""
                  aria-hidden="true"
                  className={`w-full h-full object-contain bg-black transition-opacity duration-200 pointer-events-none ${videoReady ? 'opacity-0' : 'opacity-100'}`}
                />
                <video
                  ref={videoRef}
                  src={mode === 'mp4' ? mp4Src : undefined}
                  autoPlay
                  playsInline
                  muted={muted}
                  onPlaying={(e) => {
                    if (e.currentTarget.videoWidth > 0) setVideoReady(true);
                  }}
                  onTimeUpdate={(e) => {
                    if (!videoReady && e.currentTarget.videoWidth > 0 && e.currentTarget.currentTime > 0) {
                      setVideoReady(true);
                    }
                  }}
                  className={`w-full h-full object-contain transition-opacity duration-200 ${videoReady ? 'opacity-100' : 'opacity-0'}`}
                  onError={() => {
                    if (mode === 'mp4') setMode('mjpeg');
                  }}
                />
                {!videoReady && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/65 text-white/90 text-[11px] font-medium backdrop-blur-xs pointer-events-none"
                  >
                    <span className="ms text-[14px] animate-spin">progress_activity</span>
                    HD
                  </span>
                )}
              </>
            ) : (
              <img
                ref={imgRef}
                src={imgSrc}
                alt={t('cameras.imageAlt', { name: camName(d.name) })}
                onError={(e) => {
                  if (!e.currentTarget.getAttribute('src')) return;
                  if (mode === 'mjpeg') setMode('snap');
                }}
              />
            )}
          </div>
        </div>
        {hasPtz && (
          <div className="mt-3 flex items-center justify-between gap-3 flex-wrap pt-2.5 border-t border-[var(--line)]">
            <div className="flex items-center gap-1.5">
              {ptzBtn('arrow_back', t('cameras.ptz.left'), { pan: -0.5 })}
              {ptzBtn('arrow_upward', t('cameras.ptz.up'), { tilt: 0.5 })}
              {ptzBtn('arrow_downward', t('cameras.ptz.down'), { tilt: -0.5 })}
              {ptzBtn('arrow_forward', t('cameras.ptz.right'), { pan: 0.5 })}
              {showZoom && (
                <>
                  <span className="w-px h-5 bg-[var(--line)] mx-1" aria-hidden="true" />
                  {ptzBtn('zoom_out', t('cameras.ptz.zoomOut'), { zoom: -0.5 })}
                  {ptzBtn('zoom_in', t('cameras.ptz.zoomIn'), { zoom: 0.5 })}
                </>
              )}
            </div>
          </div>
        )}
        {showRecordings && recordingsQ.data?.supported && (
          <div className="mt-3 pt-2.5 border-t border-[var(--line)] flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-semibold text-[var(--ink)]">
                {t('cameras.recordings.title')}
                {recordingsQ.data.summary?.from && recordingsQ.data.summary?.until
                  ? ` · ${new Date(recordingsQ.data.summary.from).toLocaleDateString()} – ${new Date(recordingsQ.data.summary.until).toLocaleDateString()}`
                  : ''}
              </span>
              {activeClip && (
                <button
                  type="button"
                  className="text-xs font-semibold text-[var(--acc)] hover:underline"
                  onClick={() => setActiveClip(null)}
                >
                  {t('cameras.recordings.backToLive')}
                </button>
              )}
            </div>
            {recordingsQ.data.clips.length === 0 ? (
              <p className="text-xs text-[var(--mu)]">{t('cameras.recordings.empty')}</p>
            ) : (
              <div className="max-h-40 overflow-y-auto flex flex-col gap-1">
                {recordingsQ.data.clips.map((c) => {
                  const isSel = activeClip?.token === c.token && activeClip?.start === c.start;
                  return (
                    <button
                      key={`${c.token}-${c.start}`}
                      type="button"
                      onClick={() => setActiveClip(c)}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors ${
                        isSel ? 'bg-[var(--s3)] text-[var(--ink)] font-semibold' : 'bg-[var(--s2)] text-[var(--ink2)] hover:bg-[var(--s3)]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <span className="ms text-[15px]" aria-hidden="true">{isSel ? 'play_circle' : 'movie'}</span>
                        <span>{new Date(c.start).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
                        <span className="text-[var(--mu)]">→ {new Date(c.end).toLocaleTimeString([], { timeStyle: 'short' })}</span>
                      </span>
                      {c.source && <span className="text-[11px] text-[var(--mu)] truncate">{c.source}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </motion.div>
    </dialog>
  );
}

/** Cameras on Home: grid of N cameras (default 4). If there are more, they slide in blocks of N. Refreshes every 10 s while the tab is visible. */
export function CameraGrid({ state, limit, order }: { state: CasaState; limit?: number; order?: string[] }) {
  const { t } = useTranslation('casa');
  const settings = useCameraSettings();
  const ts = useTick(10_000, !settings?.casaCameraLiveHome);
  const [big, setBig] = useState<string | null>(null);
  const [pageIdx, setPageIdx] = useState(0);
  const sliderRef = useRef<HTMLDivElement>(null);

  const rawCams = Object.values(state.devices).filter((d) => d.kind === 'camera');
  const cams = sortCameras(rawCams, order ?? settings?.casaCameraOrder);
  if (cams.length === 0) return null;

  const PAGE_SIZE = Math.max(1, limit ?? settings?.casaCamerasLimit ?? 4);
  const pages: Device[][] = [];
  for (let i = 0; i < cams.length; i += PAGE_SIZE) {
    pages.push(cams.slice(i, i + PAGE_SIZE));
  }

  const scrollToPage = (idx: number) => {
    const el = sliderRef.current;
    if (!el) return;
    const target = Math.max(0, Math.min(idx, pages.length - 1));
    setPageIdx(target);
    el.scrollTo({ left: target * el.clientWidth, behavior: 'smooth' });
  };

  const handleScroll = () => {
    const el = sliderRef.current;
    if (!el || el.clientWidth === 0) return;
    const current = Math.round(el.scrollLeft / el.clientWidth);
    if (current !== pageIdx && current >= 0 && current < pages.length) {
      setPageIdx(current);
    }
  };

  const bigDev = big ? state.devices[big] : undefined;
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 767px)').matches : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 767px)');
    setIsMobile(mq.matches);
    const on = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const mobileRow = settings?.casaCameraMobileLayout === 'row' && isMobile;

  return (
    <section className={`cams${mobileRow ? ' mob-row' : ''}`} aria-label={t('cameras.title')}>
      <div className="fh" style={{ marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Link to="/casa/seguridad" className="c-sum-title" style={{ gap: 6 }}>
          <span className="ms c-sum-icon" style={{ fontSize: 18 }} aria-hidden="true">shield</span>
          <h2 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>{t('cameras.security')}</h2>
          <span className="ms c-sum-arrow" aria-hidden="true">chevron_right</span>
        </Link>
        {pages.length > 1 && (
          <div className="cg-arrows" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <button
              type="button"
              className="ib sm"
              onClick={() => scrollToPage(pageIdx - 1)}
              disabled={pageIdx === 0}
              aria-label={t('cameras.previous')}
              style={{ width: 28, height: 28 }}
            >
              <span className="ms" style={{ fontSize: 18 }}>chevron_left</span>
            </button>
            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--mu)', minWidth: 26, textAlign: 'center' }}>
              {pageIdx + 1}/{pages.length}
            </span>
            <button
              type="button"
              className="ib sm"
              onClick={() => scrollToPage(pageIdx + 1)}
              disabled={pageIdx >= pages.length - 1}
              aria-label={t('cameras.next')}
              style={{ width: 28, height: 28 }}
            >
              <span className="ms" style={{ fontSize: 18 }}>chevron_right</span>
            </button>
          </div>
        )}
      </div>

      {mobileRow ? (
        <div className="cg-mob-row">
          {cams.map((d) => {
            const isOnvif = d.attrs.source === 'onvif' || d.id.startsWith('onvif:');
            return (
              <CamTile key={d.id} d={d} state={state} ts={ts} live={Boolean(settings?.casaCameraLiveHome) && (isOnvif || !big)} onClick={() => setBig(d.id)} />
            );
          })}
        </div>
      ) : (
      <div>
      {pages.length <= 1 ? (
        <div className="cg">
          {cams.map((d) => {
            const isOnvif = d.attrs.source === 'onvif' || d.id.startsWith('onvif:');
            return (
              <CamTile key={d.id} d={d} state={state} ts={ts} live={Boolean(settings?.casaCameraLiveHome) && (isOnvif || !big)} onClick={() => setBig(d.id)} />
            );
          })}
        </div>
      ) : (
        <>
          <div className="cg-carousel" ref={sliderRef} onScroll={handleScroll}>
            {pages.map((group, idx) => (
              <div key={idx} className="cg-page">
                <div className="cg">
                  {group.map((d) => {
                    const isOnvif = d.attrs.source === 'onvif' || d.id.startsWith('onvif:');
                    return (
                      <CamTile key={d.id} d={d} state={state} ts={idx === pageIdx ? ts : 0} live={Boolean(settings?.casaCameraLiveHome) && idx === pageIdx && (isOnvif || !big)} onClick={() => setBig(d.id)} />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          <div className="cg-dots" style={{ display: 'flex', justifyContent: 'center', gap: 6, marginTop: 8 }}>
            {pages.map((_, i) => (
              <button
                key={i}
                type="button"
                className={`cg-dot${pageIdx === i ? ' active' : ''}`}
                onClick={() => scrollToPage(i)}
                aria-label={t('cameras.page', { n: i + 1 })}
                style={{
                  width: pageIdx === i ? 16 : 6,
                  height: 6,
                  borderRadius: 3,
                  background: pageIdx === i ? 'var(--acc)' : 'var(--s3)',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                }}
              />
            ))}
          </div>
        </>
      )}
      </div>
      )}

      {bigDev && <BigCam d={bigDev} state={state} onClose={() => setBig(null)} />}
    </section>
  );
}
