import { createHash, randomBytes, randomUUID } from 'node:crypto';
import dgram from 'node:dgram';
import os from 'node:os';

export interface OnvifCredentials {
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface OnvifProbeResult {
  manufacturer: string | null;
  model: string | null;
  profileToken: string;
  rtspMain: string | null;
  rtspSub: string | null;
  snapshotUri: string | null;
  ptzUri: string | null;
  ptzSupported: boolean;
  zoomSupported: boolean;
  eventsUri: string | null;
  profileGSupported?: boolean;
}

export interface DiscoveredOnvifCamera {
  host: string;
  port: number;
  xaddr: string;
  name: string;
  hardware: string | null;
}

export interface OnvifPtzPreset {
  token: string;
  name: string;
  pos?: { x: number; y: number };
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlUnescape(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function buildSecurityHeader(username: string, password: string, timeOffsetMs = 0, extraHeaderXml = ''): string {
  const secXml = !username
    ? ''
    : (() => {
        const nonceBuf = randomBytes(16);
        const created = new Date(Date.now() + timeOffsetMs).toISOString();
        const digest = createHash('sha1')
          .update(Buffer.concat([nonceBuf, Buffer.from(created, 'utf8'), Buffer.from(password, 'utf8')]))
          .digest('base64');
        return `<Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
      <UsernameToken>
        <Username>${xmlEscape(username)}</Username>
        <Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>
        <Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonceBuf.toString('base64')}</Nonce>
        <Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>
      </UsernameToken>
    </Security>`;
      })();
  if (!secXml && !extraHeaderXml) return '';
  return `<s:Header>${secXml}${extraHeaderXml}</s:Header>`;
}

function soapEnvelope(bodyXml: string, username: string, password: string, soap11 = false, timeOffsetMs = 0, extraHeaderXml = ''): string {
  const ns = soap11 ? 'http://schemas.xmlsoap.org/soap/envelope/' : 'http://www.w3.org/2003/05/soap-envelope';
  return `<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="${ns}"
            xmlns:tds="http://www.onvif.org/ver10/device/wsdl"
            xmlns:trt="http://www.onvif.org/ver10/media/wsdl"
            xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"
            xmlns:timg="http://www.onvif.org/ver20/imaging/wsdl"
            xmlns:tse="http://www.onvif.org/ver10/search/wsdl"
            xmlns:trp="http://www.onvif.org/ver10/replay/wsdl"
            xmlns:tev="http://www.onvif.org/ver10/events/wsdl"
            xmlns:wsnt="http://docs.oasis-open.org/wsn/b-2"
            xmlns:wsa="http://www.w3.org/2005/08/addressing"
            xmlns:tt="http://www.onvif.org/ver10/schema">
  ${buildSecurityHeader(username, password, timeOffsetMs, extraHeaderXml)}
  <s:Body>${bodyXml}</s:Body>
</s:Envelope>`;
}

async function soapRequest(
  url: string,
  bodyXml: string,
  username: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8000,
  timeOffsetMs = 0,
  extraHeaderXml = '',
): Promise<string> {
  const send = async (soap11: boolean) => {
    const xml = soapEnvelope(bodyXml, username, password, soap11, timeOffsetMs, extraHeaderXml);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': soap11 ? 'text/xml; charset=utf-8' : 'application/soap+xml; charset=utf-8',
        },
        body: xml,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      return { res, text };
    } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      const code = err.name === 'TimeoutError' ? 'timeout' : (err.cause?.code ?? err.message);
      throw new Error(`ONVIF ${code} (${url})`);
    }
  };

  let { res, text } = await send(false);
  // Fallback to SOAP 1.1 for cameras that reject application/soap+xml (400/415/500)
  if (!res.ok && (res.status === 400 || res.status === 415 || res.status === 500)) {
    const retry = await send(true);
    if (retry.res.ok) {
      res = retry.res;
      text = retry.text;
    }
  }
  if (!res.ok) {
    const reason = matchTag(text, 'Text') || matchTag(text, 'faultstring') || `HTTP ${res.status}`;
    throw new Error(`ONVIF ${reason}`);
  }
  return text;
}

const timeOffsetCache = new Map<string, number>();

/** Fetches camera UTC clock (unauthenticated) to compute offset for WS-Security Created timestamp. */
async function getCameraTimeOffset(deviceUrl: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  const key = (() => {
    try {
      const u = new URL(deviceUrl);
      return `${u.hostname}:${u.port || 80}`;
    } catch {
      return deviceUrl;
    }
  })();
  if (timeOffsetCache.has(key)) return timeOffsetCache.get(key)!;
  try {
    const xml = await soapRequest(deviceUrl, '<tds:GetSystemDateAndTime/>', '', '', fetchImpl, 3000, 0);
    const utc = matchSection(xml, 'UTCDateTime');
    if (!utc) return 0;
    const y = Number(matchTag(utc, 'Year'));
    const mo = Number(matchTag(utc, 'Month'));
    const d = Number(matchTag(utc, 'Day'));
    const h = Number(matchTag(utc, 'Hour'));
    const mi = Number(matchTag(utc, 'Minute'));
    const s = Number(matchTag(utc, 'Second'));
    if (!y || !mo || !d) return 0;
    const camMs = Date.UTC(y, mo - 1, d, h || 0, mi || 0, s || 0);
    const offset = Number.isFinite(camMs) ? camMs - Date.now() : 0;
    timeOffsetCache.set(key, offset);
    return offset;
  } catch {
    return 0;
  }
}

function cachedOffsetFor(url: string): number {
  try {
    const u = new URL(url);
    return timeOffsetCache.get(`${u.hostname}:${u.port || 80}`) ?? 0;
  } catch {
    return 0;
  }
}

/** Ensures the camera clock offset is populated even after a server restart before calling PTZ/Events. */
async function ensureOffsetFor(serviceUrl: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  try {
    const u = new URL(serviceUrl);
    const key = `${u.hostname}:${u.port || 80}`;
    if (timeOffsetCache.has(key)) return timeOffsetCache.get(key)!;
    const deviceUrl = `${u.protocol}//${u.hostname}:${u.port || 80}/onvif/device_service`;
    return await getCameraTimeOffset(deviceUrl, fetchImpl);
  } catch {
    return 0;
  }
}

/** Extracts text inside `<prefix:tagName ...>value</prefix:tagName>`. */
function matchTag(xml: string, tagName: string): string | null {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${tagName}>`, 'i');
  const m = xml.match(re);
  return m ? xmlUnescape(m[1].trim()) : null;
}

function matchSection(xml: string, tagName: string): string | null {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${tagName}>`, 'i');
  const m = xml.match(re);
  return m ? m[0] : null;
}

/** Rewrites an XAddr returned by a camera to enforce http(s) and pin hostname to the configured camera host. */
export function normalizeXAddr(xaddr: string | null, host: string, port: number): string | null {
  if (!xaddr) return null;
  try {
    const u = new URL(xaddr);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname || u.hostname === '0.0.0.0' || u.hostname === '127.0.0.1') {
      u.port = String(port);
    }
    u.hostname = host;
    return u.toString();
  } catch {
    return null;
  }
}

/** Probes an ONVIF Profile S camera for device info, media profiles, RTSP URIs, snapshot URI and PTZ capabilities. */
export async function probeOnvifCamera(
  creds: OnvifCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<OnvifProbeResult> {
  const deviceUrl = `http://${creds.host}:${creds.port}/onvif/device_service`;
  const timeOffsetMs = await getCameraTimeOffset(deviceUrl, fetchImpl);

  // 1. GetCapabilities (Media & PTZ XAddrs)
  const capXml = await soapRequest(
    deviceUrl,
    '<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>',
    creds.username,
    creds.password,
    fetchImpl,
    8000,
    timeOffsetMs,
  );
  const mediaSec = matchSection(capXml, 'Media');
  const ptzSec = matchSection(capXml, 'PTZ');
  const eventsSec = matchSection(capXml, 'Events');
  const mediaUrl = normalizeXAddr(mediaSec ? matchTag(mediaSec, 'XAddr') : null, creds.host, creds.port) ?? `http://${creds.host}:${creds.port}/onvif/media_service`;
  const ptzUrl = normalizeXAddr(ptzSec ? matchTag(ptzSec, 'XAddr') : null, creds.host, creds.port);
  const eventsUri = normalizeXAddr(eventsSec ? matchTag(eventsSec, 'XAddr') : null, creds.host, creds.port);

  // 2. GetDeviceInformation (optional, non-fatal if camera restricts it)
  let manufacturer: string | null = null;
  let model: string | null = null;
  try {
    const infoXml = await soapRequest(deviceUrl, '<tds:GetDeviceInformation/>', creds.username, creds.password, fetchImpl, 8000, timeOffsetMs);
    manufacturer = matchTag(infoXml, 'Manufacturer');
    model = matchTag(infoXml, 'Model');
  } catch {
    /* some cameras restrict GetDeviceInformation */
  }

  // 3. GetProfiles
  const profXml = await soapRequest(mediaUrl, '<trt:GetProfiles/>', creds.username, creds.password, fetchImpl, 8000, timeOffsetMs);
  const profileBlocks = [...profXml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?Profiles\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?Profiles>/gi)];
  const profiles = profileBlocks
    .map((m) => {
      const attrs = m[1];
      const body = m[2];
      const tokenMatch = attrs.match(/\btoken=["']([^"']+)["']/i);
      const token = tokenMatch ? xmlUnescape(tokenMatch[1]) : null;
      const encSec = matchSection(body, 'VideoEncoderConfiguration') ?? body;
      const width = Number(matchTag(encSec, 'Width') ?? matchTag(body, 'Width') ?? 0);
      const hasPtz = /PTZConfiguration/i.test(body);
      return token ? { token, width, hasPtz } : null;
    })
    .filter((p): p is { token: string; width: number; hasPtz: boolean } => p !== null);

  if (profiles.length === 0) throw new Error('ONVIF no_profiles');

  // Sort by width descending: highest resolution = main stream, lowest = sub stream
  const sorted = [...profiles].sort((a, b) => b.width - a.width);
  const mainProfile = sorted[0];
  const subProfile = sorted.length > 1 ? sorted[sorted.length - 1] : null;
  const ptzSupported = Boolean(ptzUrl && profiles.some((p) => p.hasPtz));

  // 4. GetStreamUri (main & optional sub)
  const getRtsp = async (token: string): Promise<string | null> => {
    try {
      const xml = await soapRequest(
        mediaUrl,
        `<trt:GetStreamUri>
          <trt:StreamSetup>
            <tt:Stream>RTP-Unicast</tt:Stream>
            <tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport>
          </trt:StreamSetup>
          <trt:ProfileToken>${xmlEscape(token)}</trt:ProfileToken>
        </trt:GetStreamUri>`,
        creds.username,
        creds.password,
        fetchImpl,
        8000,
        timeOffsetMs,
      );
      return matchTag(xml, 'Uri');
    } catch {
      return null;
    }
  };

  let rtspMain = await getRtsp(mainProfile.token);
  let rtspSub = subProfile ? await getRtsp(subProfile.token) : null;
  // Sanity check: if RTSP URLs clearly indicate main/sub are reversed (e.g. subtype=1 vs subtype=0), swap them.
  if (rtspMain && rtspSub) {
    const looksSub = (u: string) => /(?:subtype=1|[/_-]sub(?:stream)?\b|stream2\b|\/102\b)/i.test(u);
    const looksMain = (u: string) => /(?:subtype=0|[/_-]main(?:stream)?\b|stream1\b|\/101\b)/i.test(u);
    if (looksSub(rtspMain) && looksMain(rtspSub)) {
      [rtspMain, rtspSub] = [rtspSub, rtspMain];
    }
  }

  // 5. GetSnapshotUri
  let snapshotUri: string | null = null;
  try {
    const snapXml = await soapRequest(
      mediaUrl,
      `<trt:GetSnapshotUri><trt:ProfileToken>${xmlEscape(mainProfile.token)}</trt:ProfileToken></trt:GetSnapshotUri>`,
      creds.username,
      creds.password,
      fetchImpl,
      8000,
      timeOffsetMs,
    );
    snapshotUri = normalizeXAddr(matchTag(snapXml, 'Uri'), creds.host, creds.port);
  } catch {
    snapshotUri = null;
  }

  const zoomSupported = ptzSupported && ptzUrl
    ? await onvifPtzHasZoom(
        { ptzUri: ptzUrl, username: creds.username, password: creds.password },
        fetchImpl,
      )
    : false;

  const profileG = await resolveProfileGUris(
    { host: creds.host, port: creds.port, username: creds.username, password: creds.password },
    fetchImpl,
  );

  return {
    manufacturer,
    model,
    profileToken: mainProfile.token,
    rtspMain,
    rtspSub,
    snapshotUri,
    ptzUri: ptzSupported ? ptzUrl : null,
    ptzSupported,
    zoomSupported,
    eventsUri,
    profileGSupported: Boolean(profileG),
  };
}

export interface OnvifPtzCapabilities {
  zoomSupported: boolean;
  absoluteSupported: boolean;
  homeSupported: boolean;
  presetsSupported: boolean;
}

const ptzCapsCache = new Map<string, OnvifPtzCapabilities>();

/** Inspects ONVIF PTZ XML (GetNodes / GetConfigurations) to see if a real zoom space with Min < Max exists. */
export function xmlSupportsZoom(xml: string): boolean {
  const spaceTags = [
    'ContinuousZoomVelocitySpace',
    'RelativeZoomTranslationSpace',
    'AbsoluteZoomPositionSpace',
    'ZoomLimits',
  ];
  for (const tag of spaceTags) {
    const sec = matchSection(xml, tag);
    if (!sec) continue;
    const minStr = matchTag(sec, 'Min');
    const maxStr = matchTag(sec, 'Max');
    if (minStr !== null && maxStr !== null) {
      const min = Number(minStr);
      const max = Number(maxStr);
      if (Number.isFinite(min) && Number.isFinite(max) && max > min) return true;
      continue;
    }
    if (/ZoomSpaces/i.test(sec)) return true;
  }
  return false;
}

/** Parses ONVIF GetNodes / GetConfigurations XML for zoom, absolute move, home and preset support. */
export function parsePtzCapabilitiesXml(xml: string): OnvifPtzCapabilities {
  const zoomSupported = xmlSupportsZoom(xml);
  const absSec = matchSection(xml, 'AbsolutePanTiltPositionSpace');
  const absoluteSupported = Boolean(absSec);
  const homeTag = matchTag(xml, 'HomeSupported')?.toLowerCase();
  const maxPresetsStr = matchTag(xml, 'MaximumNumberOfPresets');
  const maxPresets = maxPresetsStr !== null ? Number(maxPresetsStr) : NaN;
  const presetsSupported = absoluteSupported || (Number.isFinite(maxPresets) ? maxPresets > 0 : /Preset/i.test(xml));
  const homeSupported = homeTag === 'true' || presetsSupported;
  return { zoomSupported, absoluteSupported, homeSupported, presetsSupported };
}

/** Detects PTZ hardware capabilities (zoom, absolute move, home, presets) from ONVIF GetNodes. */
export async function onvifPtzGetCapabilities(
  cam: { ptzUri: string; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
  skipCache = false,
): Promise<OnvifPtzCapabilities> {
  if (!skipCache && ptzCapsCache.has(cam.ptzUri)) {
    return ptzCapsCache.get(cam.ptzUri)!;
  }
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  let caps: OnvifPtzCapabilities = {
    zoomSupported: false,
    absoluteSupported: false,
    homeSupported: false,
    presetsSupported: false,
  };
  try {
    const nodesXml = await soapRequest(cam.ptzUri, '<tptz:GetNodes/>', cam.username, cam.password, fetchImpl, 5000, offset);
    caps = parsePtzCapabilitiesXml(nodesXml);
  } catch {
    try {
      const cfgXml = await soapRequest(cam.ptzUri, '<tptz:GetConfigurations/>', cam.username, cam.password, fetchImpl, 5000, offset);
      caps = parsePtzCapabilitiesXml(cfgXml);
    } catch {
      /* keep conservative defaults */
    }
  }
  ptzCapsCache.set(cam.ptzUri, caps);
  return caps;
}

/** Checks whether an ONVIF PTZ camera actually has motorized zoom (many PT cameras only pan & tilt). */
export async function onvifPtzHasZoom(
  cam: { ptzUri: string; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
  skipCache = false,
): Promise<boolean> {
  const caps = await onvifPtzGetCapabilities(cam, fetchImpl, skipCache);
  return caps.zoomSupported;
}

/** Sends ONVIF PTZ ContinuousMove (pan/tilt/zoom in [-1, 1]), with space + RelativeMove fallback for zoom. */
export async function onvifPtzMove(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  vec: { pan?: number; tilt?: number; zoom?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const clamp = (n: number) => Math.max(-1, Math.min(1, n));
  const x = clamp(vec.pan ?? 0);
  const y = clamp(vec.tilt ?? 0);
  const z = clamp(vec.zoom ?? 0);
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  const isZoomOnly = z !== 0 && x === 0 && y === 0;
  const panTiltXml = x !== 0 || y !== 0 ? `<tt:PanTilt x="${x.toFixed(2)}" y="${y.toFixed(2)}"/>` : '';
  const zoomXmlWithSpace = z !== 0 ? `<tt:Zoom x="${z.toFixed(2)}" space="http://www.onvif.org/ver10/tptz/ZoomSpaces/VelocityGenericSpace"/>` : '';
  const zoomXmlPlain = z !== 0 ? `<tt:Zoom x="${z.toFixed(2)}"/>` : '';

  try {
    await soapRequest(
      cam.ptzUri,
      `<tptz:ContinuousMove>
        <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
        <tptz:Velocity>${panTiltXml}${isZoomOnly ? zoomXmlWithSpace : zoomXmlPlain}</tptz:Velocity>
        <tptz:Timeout>PT5S</tptz:Timeout>
      </tptz:ContinuousMove>`,
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      offset,
    );
  } catch (err) {
    if (!isZoomOnly) throw err;
    // Fallback 1: ContinuousMove without space attribute
    try {
      await soapRequest(
        cam.ptzUri,
        `<tptz:ContinuousMove>
          <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
          <tptz:Velocity>${zoomXmlPlain}</tptz:Velocity>
          <tptz:Timeout>PT5S</tptz:Timeout>
        </tptz:ContinuousMove>`,
        cam.username,
        cam.password,
        fetchImpl,
        5000,
        offset,
      );
      return;
    } catch {
      // Fallback 2: RelativeMove zoom step
      await soapRequest(
        cam.ptzUri,
        `<tptz:RelativeMove>
          <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
          <tptz:Translation><tt:Zoom x="${(z * 0.25).toFixed(2)}" space="http://www.onvif.org/ver10/tptz/ZoomSpaces/TranslationGenericSpace"/></tptz:Translation>
        </tptz:RelativeMove>`,
        cam.username,
        cam.password,
        fetchImpl,
        5000,
        offset,
      );
    }
  }
}

/** Sends ONVIF PTZ Stop for pan/tilt and zoom. */
export async function onvifPtzStop(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  await soapRequest(
    cam.ptzUri,
    `<tptz:Stop>
      <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
      <tptz:PanTilt>true</tptz:PanTilt>
      <tptz:Zoom>true</tptz:Zoom>
    </tptz:Stop>`,
    cam.username,
    cam.password,
    fetchImpl,
    5000,
    offset,
  );
}

/** Lists saved ONVIF PTZ presets. */
export async function onvifPtzGetPresets(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
): Promise<OnvifPtzPreset[]> {
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  const xml = await soapRequest(
    cam.ptzUri,
    `<tptz:GetPresets><tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken></tptz:GetPresets>`,
    cam.username,
    cam.password,
    fetchImpl,
    5000,
    offset,
  );
  const blocks = [...xml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?Preset\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?Preset>)/gi)];
  return blocks
    .map((m) => {
      const attrs = m[1] ?? '';
      const body = m[2] ?? '';
      const tokenMatch = attrs.match(/\btoken=["']([^"']+)["']/i);
      const token = tokenMatch ? xmlUnescape(tokenMatch[1]) : null;
      const nameAttr = attrs.match(/\bname=["']([^"']+)["']/i);
      const name = matchTag(body, 'Name') ?? (nameAttr ? xmlUnescape(nameAttr[1]) : null) ?? token;
      return token && name ? { token, name } : null;
    })
    .filter((p): p is OnvifPtzPreset => p !== null)
    .slice(0, 24);
}

/** Reads the camera's current normalized PTZ Pan/Tilt position via ONVIF GetStatus (returns null if unsupported). */
export async function onvifPtzGetStatus(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ x: number; y: number } | null> {
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  try {
    const xml = await soapRequest(
      cam.ptzUri,
      `<tptz:GetStatus><tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken></tptz:GetStatus>`,
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      offset,
    );
    const posSec = matchSection(xml, 'Position') ?? xml;
    const ptM = posSec.match(/<(?:[a-zA-Z0-9_-]+:)?PanTilt\b([^>]*)\/?>/i);
    if (!ptM) return null;
    const attrs = ptM[1];
    const xm = attrs.match(/\bx=["']([^"']+)["']/i);
    const ym = attrs.match(/\by=["']([^"']+)["']/i);
    if (!xm || !ym) return null;
    const x = Number(xm[1]);
    const y = Number(ym[1]);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  } catch {
    return null;
  }
}

/** Moves camera directly to absolute normalized Pan/Tilt coordinates via ONVIF AbsoluteMove (tries PositionGenericSpace then plain). */
export async function onvifPtzAbsoluteMove(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  pos: { x: number; y: number },
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  try {
    await soapRequest(
      cam.ptzUri,
      `<tptz:AbsoluteMove>
        <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
        <tptz:Position><tt:PanTilt x="${pos.x.toFixed(4)}" y="${pos.y.toFixed(4)}" space="http://www.onvif.org/ver10/tptz/PanTiltSpaces/PositionGenericSpace"/></tptz:Position>
      </tptz:AbsoluteMove>`,
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      offset,
    );
  } catch {
    await soapRequest(
      cam.ptzUri,
      `<tptz:AbsoluteMove>
        <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
        <tptz:Position><tt:PanTilt x="${pos.x.toFixed(4)}" y="${pos.y.toFixed(4)}"/></tptz:Position>
      </tptz:AbsoluteMove>`,
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      offset,
    );
  }
}

/** Moves camera to a saved ONVIF PTZ preset. */
export async function onvifPtzGotoPreset(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  presetToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  await soapRequest(
    cam.ptzUri,
    `<tptz:GotoPreset>
      <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
      <tptz:PresetToken>${xmlEscape(presetToken)}</tptz:PresetToken>
    </tptz:GotoPreset>`,
    cam.username,
    cam.password,
    fetchImpl,
    5000,
    offset,
  );
}

/** Saves the current PTZ position as a named preset and returns its token (retries with ASCII name and explicit numeric slot token). */
export async function onvifPtzSetPreset(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  presetName: string,
  fetchImpl: typeof fetch = fetch,
  preferredToken?: string,
): Promise<string | null> {
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  const cleanName = presetName.trim();
  const asciiName = cleanName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]/g, '_') || 'Preset';

  const sendSet = async (name?: string, token?: string) => {
    const nameXml = name ? `<tptz:PresetName>${xmlEscape(name)}</tptz:PresetName>` : '';
    const tokenXml = token ? `<tptz:PresetToken>${xmlEscape(token)}</tptz:PresetToken>` : '';
    const xml = await soapRequest(
      cam.ptzUri,
      `<tptz:SetPreset>
        <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
        ${nameXml}
        ${tokenXml}
      </tptz:SetPreset>`,
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      offset,
    );
    return matchTag(xml, 'PresetToken') ?? token ?? null;
  };

  // 1. Standard ONVIF SetPreset: omit PresetToken when creating a new preset (only pass existingToken when updating)
  try {
    const tok = await sendSet(cleanName, preferredToken);
    if (tok) return tok;
  } catch {
    /* try fallbacks below */
  }
  // 2. Fallback without PresetToken if preferredToken was rejected
  if (preferredToken) {
    try {
      const tok = await sendSet(cleanName, undefined);
      if (tok) return tok;
    } catch {
      /* try fallbacks below */
    }
  }
  // 3. Fallback with ASCII-only name
  if (asciiName !== cleanName) {
    try {
      const tok = await sendSet(asciiName, undefined);
      if (tok) return tok;
    } catch {
      /* try fallbacks below */
    }
  }
  // 4. Fallback with explicit numeric slot token
  const slot = preferredToken || '1';
  try {
    const tok = await sendSet(asciiName, slot);
    if (tok) return tok;
  } catch {
    /* try token-only */
  }
  // 5. Last resort: token-only without PresetName
  return await sendSet(undefined, slot);
}

/** Deletes a saved ONVIF PTZ preset by token. */
export async function onvifPtzRemovePreset(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  presetToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  await soapRequest(
    cam.ptzUri,
    `<tptz:RemovePreset>
      <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
      <tptz:PresetToken>${xmlEscape(presetToken)}</tptz:PresetToken>
    </tptz:RemovePreset>`,
    cam.username,
    cam.password,
    fetchImpl,
    5000,
    offset,
  );
}

/** Moves camera to its Home position (prefers saved "Home" preset token for broad Dahua/Imou/Reolink compatibility). */
export async function onvifPtzGotoHome(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
  knownHomeToken?: string,
): Promise<void> {
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  let targetToken = knownHomeToken;
  if (!targetToken) {
    const presets = await onvifPtzGetPresets(cam, fetchImpl).catch(() => []);
    targetToken = presets.find((p) => p.name.trim().toLowerCase() === 'home')?.token;
  }
  if (targetToken) {
    try {
      await onvifPtzGotoPreset(cam, targetToken, fetchImpl);
      return;
    } catch {
      /* fall through to GotoHomePosition */
    }
  }
  await soapRequest(
    cam.ptzUri,
    `<tptz:GotoHomePosition>
      <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
    </tptz:GotoHomePosition>`,
    cam.username,
    cam.password,
    fetchImpl,
    5000,
    offset,
  );
}

/** Sets the current PTZ position as Home by saving/updating a "Home" preset (slot "1" fallback) and calling SetHomePosition best-effort. */
export async function onvifPtzSetHome(
  cam: { ptzUri: string; profileToken: string; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
  knownHomeToken?: string,
): Promise<string | null> {
  const offset = await ensureOffsetFor(cam.ptzUri, fetchImpl);
  let existingToken = knownHomeToken;
  if (!existingToken) {
    const presets = await onvifPtzGetPresets(cam, fetchImpl).catch(() => []);
    existingToken = presets.find((p) => p.name.trim().toLowerCase() === 'home')?.token;
  }
  const savedToken = await onvifPtzSetPreset(cam, 'Home', fetchImpl, existingToken || '1');
  // Also call SetHomePosition best-effort for cameras that honor native Home
  try {
    await soapRequest(
      cam.ptzUri,
      `<tptz:SetHomePosition>
        <tptz:ProfileToken>${xmlEscape(cam.profileToken)}</tptz:ProfileToken>
      </tptz:SetHomePosition>`,
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      offset,
    );
  } catch {
    /* ignore if native SetHomePosition is unsupported */
  }
  return savedToken;
}

export type OnvifIrMode = 'AUTO' | 'ON' | 'OFF';

const imagingTargetCache = new Map<string, { imagingUri: string; videoSourceToken: string } | null>();

async function resolveImagingTarget(
  cam: { host: string; port: number; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ imagingUri: string; videoSourceToken: string } | null> {
  const key = `${cam.host}:${cam.port}`;
  if (imagingTargetCache.has(key)) return imagingTargetCache.get(key)!;
  const deviceUrl = `http://${cam.host}:${cam.port}/onvif/device_service`;
  const offset = await getCameraTimeOffset(deviceUrl, fetchImpl);
  try {
    const capXml = await soapRequest(
      deviceUrl,
      '<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>',
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      offset,
    );
    const imgSec = matchSection(capXml, 'Imaging');
    const mediaSec = matchSection(capXml, 'Media');
    const imagingUri = normalizeXAddr(imgSec ? matchTag(imgSec, 'XAddr') : null, cam.host, cam.port);
    const mediaUri =
      normalizeXAddr(mediaSec ? matchTag(mediaSec, 'XAddr') : null, cam.host, cam.port) ??
      `http://${cam.host}:${cam.port}/onvif/media_service`;
    if (!imagingUri) {
      imagingTargetCache.set(key, null);
      return null;
    }
    const vsXml = await soapRequest(mediaUri, '<trt:GetVideoSources/>', cam.username, cam.password, fetchImpl, 5000, offset);
    const tokM = vsXml.match(/<(?:[a-zA-Z0-9_-]+:)?VideoSources\b[^>]*\btoken=["']([^"']+)["']/i);
    const videoSourceToken = tokM ? xmlUnescape(tokM[1]) : null;
    if (!videoSourceToken) {
      imagingTargetCache.set(key, null);
      return null;
    }
    const res = { imagingUri, videoSourceToken };
    imagingTargetCache.set(key, res);
    return res;
  } catch {
    imagingTargetCache.set(key, null);
    return null;
  }
}

/** Reads the camera's IR cut filter mode (AUTO / ON / OFF) via ONVIF Imaging service. */
export async function onvifGetIrMode(
  cam: { host: string; port: number; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ supported: boolean; mode: OnvifIrMode | null }> {
  const target = await resolveImagingTarget(cam, fetchImpl);
  if (!target) return { supported: false, mode: null };
  try {
    const xml = await soapRequest(
      target.imagingUri,
      `<timg:GetImagingSettings><timg:VideoSourceToken>${xmlEscape(target.videoSourceToken)}</timg:VideoSourceToken></timg:GetImagingSettings>`,
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      cachedOffsetFor(target.imagingUri),
    );
    const raw = matchTag(xml, 'IrCutFilter')?.toUpperCase();
    if (raw === 'AUTO' || raw === 'ON' || raw === 'OFF') {
      return { supported: true, mode: raw };
    }
    return { supported: false, mode: null };
  } catch {
    return { supported: false, mode: null };
  }
}

/** Sets the camera's IR cut filter mode (AUTO = auto, ON = day/color, OFF = night/IR) via ONVIF Imaging service. */
export async function onvifSetIrMode(
  cam: { host: string; port: number; username: string; password: string },
  mode: OnvifIrMode,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const target = await resolveImagingTarget(cam, fetchImpl);
  if (!target) throw new Error('ONVIF imaging_unavailable');
  await soapRequest(
    target.imagingUri,
    `<timg:SetImagingSettings>
      <timg:VideoSourceToken>${xmlEscape(target.videoSourceToken)}</timg:VideoSourceToken>
      <timg:ImagingSettings><tt:IrCutFilter>${mode}</tt:IrCutFilter></timg:ImagingSettings>
      <timg:ForcePersistence>true</timg:ForcePersistence>
    </timg:SetImagingSettings>`,
    cam.username,
    cam.password,
    fetchImpl,
    5000,
    cachedOffsetFor(target.imagingUri),
  );
}

/** Remotely reboots an ONVIF camera via Device Management SystemReboot. */
export async function onvifReboot(
  cam: { host: string; port: number; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const deviceUrl = `http://${cam.host}:${cam.port}/onvif/device_service`;
  const offset = await getCameraTimeOffset(deviceUrl, fetchImpl);
  const xml = await soapRequest(deviceUrl, '<tds:SystemReboot/>', cam.username, cam.password, fetchImpl, 8000, offset);
  return matchTag(xml, 'Message') ?? 'Rebooting';
}

/** Fetches a JPEG snapshot from an ONVIF camera's snapshotUri with HTTP Basic or Digest auth fallback. */
export async function fetchOnvifSnapshot(
  snapshotUri: string,
  username: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ contentType: string; body: Buffer }> {
  const headers: Record<string, string> = {};
  if (username) {
    headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  }
  let res = await fetchImpl(snapshotUri, { headers, signal: AbortSignal.timeout(8000) });

  // HTTP Digest auth challenge fallback (common on Hikvision, Dahua, Reolink, Tapo)
  if (res.status === 401 && username) {
    const wwwAuth = res.headers.get('www-authenticate') ?? '';
    if (/^Digest\s/i.test(wwwAuth)) {
      const param = (k: string) => {
        const m = wwwAuth.match(new RegExp(`${k}="([^"]+)"`, 'i')) ?? wwwAuth.match(new RegExp(`${k}=([^,\\s]+)`, 'i'));
        return m ? m[1] : '';
      };
      const realm = param('realm');
      const nonce = param('nonce');
      const qop = param('qop');
      const opaque = param('opaque');
      const u = new URL(snapshotUri);
      const uri = u.pathname + u.search;
      const md5 = (s: string) => createHash('md5').update(s).digest('hex');
      const ha1 = md5(`${username}:${realm}:${password}`);
      const ha2 = md5(`GET:${uri}`);
      const nc = '00000001';
      const cnonce = randomBytes(8).toString('hex');
      const response = qop
        ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`)
        : md5(`${ha1}:${nonce}:${ha2}`);
      const parts = [
        `username="${username}"`,
        `realm="${realm}"`,
        `nonce="${nonce}"`,
        `uri="${uri}"`,
        `response="${response}"`,
      ];
      if (qop) parts.push(`qop=auth`, `nc=${nc}`, `cnonce="${cnonce}"`);
      if (opaque) parts.push(`opaque="${opaque}"`);
      res = await fetchImpl(snapshotUri, {
        headers: { Authorization: `Digest ${parts.join(', ')}` },
        signal: AbortSignal.timeout(8000),
      });
    }
  }

  if (!res.ok) throw new Error(`snapshot_http_${res.status}`);
  return {
    contentType: res.headers.get('content-type') ?? 'image/jpeg',
    body: Buffer.from(await res.arrayBuffer()),
  };
}

/** Expands comma-separated IPv4 addresses or /24-/30 CIDRs (e.g. "10.0.0.0/24, 192.168.0.0/24") into host IPs. */
export function expandSubnetIps(raw: string | string[]): string[] {
  const parts = (Array.isArray(raw) ? raw : raw.split(/[\s,;]+/))
    .map((s) => s.trim())
    .filter(Boolean);
  const ips = new Set<string>();
  const MAX_IPS = 1024;
  for (const part of parts) {
    if (ips.size >= MAX_IPS) break;
    const cidr = part.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/);
    if (!cidr) continue;
    const octets = [Number(cidr[1]), Number(cidr[2]), Number(cidr[3]), Number(cidr[4])];
    if (octets.some((n) => n < 0 || n > 255)) continue;
    const prefix = cidr[5] !== undefined ? Number(cidr[5]) : 32;
    if (prefix === 32) {
      ips.add(octets.join('.'));
    } else if (prefix >= 24 && prefix <= 30) {
      const hostBits = 32 - prefix;
      const count = (1 << hostBits) - 2;
      const base = octets[3] & (~((1 << hostBits) - 1) & 0xff);
      for (let i = 1; i <= count && ips.size < MAX_IPS; i++) {
        ips.add(`${octets[0]}.${octets[1]}.${octets[2]}.${base + i}`);
      }
    }
  }
  return [...ips];
}

function localIpv4Subnets(): string[] {
  const subnets = new Set<string>();
  try {
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces)) {
      for (const iface of list ?? []) {
        if (iface.family !== 'IPv4' || iface.internal) continue;
        const m = iface.address.match(/^(\d+)\.(\d+)\.(\d+)\.\d+$/);
        if (!m) continue;
        subnets.add(`${m[1]}.${m[2]}.${m[3]}.0/24`);
      }
    }
  } catch {
    /* ignore */
  }
  return [...subnets];
}

/**
 * WS-Discovery for ONVIF cameras:
 * - Multicast 239.255.255.250:3702 (same VLAN when on host network)
 * - Unicast UDP :3702 across specified subnets/CIDRs (crosses VLANs/routers AND works inside Docker bridge!)
 */
export async function discoverOnvifCameras(
  opts: number | { timeoutMs?: number; subnets?: string | string[] } = 2500,
): Promise<DiscoveredOnvifCamera[]> {
  const timeoutMs = typeof opts === 'number' ? opts : (opts.timeoutMs ?? 3000);
  const rawSubnets = typeof opts === 'number' ? [] : (opts.subnets ?? []);
  const explicitIps = expandSubnetIps(rawSubnets);
  const targetIps = explicitIps.length > 0 ? explicitIps : expandSubnetIps(localIpv4Subnets());

  const probeXml = `<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
            xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
            xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
            xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <e:Header>
    <w:MessageID>uuid:${randomUUID()}</w:MessageID>
    <w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
    <w:Action a:mustUnderstand="true" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>
  </e:Header>
  <e:Body>
    <d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe>
  </e:Body>
</e:Envelope>`;

  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredOnvifCamera>();
    let socket: dgram.Socket;
    let closed = false;
    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve([]);
      return;
    }

    const done = () => {
      if (closed) return;
      closed = true;
      try {
        socket.close();
      } catch {
        /* ignore */
      }
      resolve([...found.values()]);
    };

    const timer = setTimeout(done, timeoutMs);
    socket.on('error', () => {
      clearTimeout(timer);
      done();
    });
    socket.on('message', (msg, rinfo) => {
      const xml = msg.toString('utf8');
      const xaddrsRaw = matchTag(xml, 'XAddrs');
      if (!xaddrsRaw) return;
      const xaddr = xaddrsRaw.split(/\s+/).find((x) => /^https?:\/\//i.test(x));
      if (!xaddr) return;
      try {
        const u = new URL(xaddr);
        const host = u.hostname && u.hostname !== '0.0.0.0' && u.hostname !== '127.0.0.1' ? u.hostname : rinfo.address;
        const port = u.port ? Number(u.port) : 80;
        const key = `${host}:${port}`;
        if (found.has(key)) return;
        const scopes = matchTag(xml, 'Scopes') ?? '';
        const scopeVal = (prefix: string) => {
          const m = scopes.match(new RegExp(`onvif://www\\.onvif\\.org/${prefix}/([^\\s]+)`, 'i'));
          return m ? decodeURIComponent(m[1]).replace(/_/g, ' ') : null;
        };
        const hardware = scopeVal('hardware');
        const name = scopeVal('name') ?? hardware ?? `ONVIF ${host}`;
        found.set(key, { host, port, xaddr, name, hardware });
      } catch {
        /* ignore malformed XAddr */
      }
    });

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        const buf = Buffer.from(probeXml, 'utf8');
        socket.send(buf, 0, buf.length, 3702, '239.255.255.250');
        const BATCH = 32;
        let idx = 0;
        const sendBatch = () => {
          if (closed) return;
          const end = Math.min(idx + BATCH, targetIps.length);
          for (; idx < end; idx++) {
            try {
              socket.send(buf, 0, buf.length, 3702, targetIps[idx]);
            } catch {
              /* ignore unreachable host */
            }
          }
          if (idx < targetIps.length) {
            setTimeout(sendBatch, 15);
          }
        };
        if (targetIps.length > 0) sendBatch();
      } catch {
        clearTimeout(timer);
        done();
      }
    });
  });
}

export type OnvifMotionKind = 'person' | 'vehicle' | 'line' | 'intrusion' | 'tamper' | 'motion';

const MOTION_TOPIC_RE = /(?:MotionAlarm|CellMotionDetector|FieldDetector|LineDetector|Tripwire|Intrusion|Tamper|GlobalSceneChange|SmartMotion|SMD|IVS|VMD|VideoAnalytics|Motion|People|Human|Person|Vehicle|Car)/i;
const MOTION_ITEM_NAME_RE = /^(?:State|IsMotion|IsInside|Active|LogicalState|IsTamper|Motion|Status|Value)$/i;

function classifyOnvifTopic(topic: string): OnvifMotionKind {
  if (/Tamper|GlobalSceneChange|ImageTooDark|ImageTooBlurry/i.test(topic)) return 'tamper';
  if (/Human|People|Person|Face/i.test(topic)) return 'person';
  if (/Vehicle|Car|LicensePlate/i.test(topic)) return 'vehicle';
  if (/LineDetector|Tripwire|Crossed/i.test(topic)) return 'line';
  if (/FieldDetector|ObjectsInside|Intrusion/i.test(topic)) return 'intrusion';
  return 'motion';
}

/**
 * Parses ONVIF PullMessages XML for motion & smart-detection events (person, vehicle, line, intrusion, tamper, motion).
 * Returns `{ active, kind }` or `null` if no relevant event was present.
 */
const KIND_PRIORITY: Record<OnvifMotionKind, number> = {
  tamper: 5,
  intrusion: 4,
  person: 3,
  vehicle: 3,
  line: 2,
  motion: 1,
};

export function parseOnvifDetectionEvent(xml: string): { active: boolean; kind: OnvifMotionKind; topic?: string } | null {
  const blocks = [...xml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?NotificationMessage\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?NotificationMessage>/gi)];
  let bestTrue: { active: true; kind: OnvifMotionKind; topic?: string } | null = null;
  let lastFalse: { active: false; kind: OnvifMotionKind; topic?: string } | null = null;

  for (const m of blocks) {
    const body = m[1];
    const topic = matchTag(body, 'Topic') ?? '';
    if (!MOTION_TOPIC_RE.test(topic)) continue;
    let kind = classifyOnvifTopic(topic);
    const dataSec = matchSection(body, 'Data') ?? body;
    const items = [...dataSec.matchAll(/<(?:[a-zA-Z0-9_-]+:)?SimpleItem\b([^>]*)\/?>/gi)];
    let matchedBool = false;
    for (const item of items) {
      const attrs = item[1];
      const nameM = attrs.match(/\bName=["']([^"']+)["']/i);
      const valM = attrs.match(/\bValue=["']([^"']+)["']/i);
      if (!nameM || !valM) continue;
      const name = nameM[1];
      const rawVal = valM[1].trim();
      // Refine kind from SmartMotion / Analytics ObjectType if provided (e.g. Dahua/Hikvision SMD)
      if (/^(?:ObjectType|TargetType|Class)$/i.test(name)) {
        if (/Human|People|Person/i.test(rawVal)) kind = 'person';
        else if (/Vehicle|Car|Truck|Bus|Bike/i.test(rawVal)) kind = 'vehicle';
        continue;
      }
      if (!MOTION_ITEM_NAME_RE.test(name)) continue;
      const v = rawVal.toLowerCase();
      if (v === 'true' || v === '1') {
        if (!bestTrue || KIND_PRIORITY[kind] >= KIND_PRIORITY[bestTrue.kind]) {
          bestTrue = { active: true, kind, topic };
        }
        matchedBool = true;
      } else if (v === 'false' || v === '0') {
        lastFalse = { active: false, kind, topic };
        matchedBool = true;
      }
    }
    // Line crossing events often carry only ObjectId (no State boolean) — treat as active pulse
    if (!matchedBool && kind === 'line' && /ObjectId/i.test(dataSec)) {
      if (!bestTrue || KIND_PRIORITY[kind] >= KIND_PRIORITY[bestTrue.kind]) {
        bestTrue = { active: true, kind, topic };
      }
    }
  }
  return bestTrue ?? lastFalse;
}

/**
 * Parses ONVIF PullMessages XML for motion / smart-detection events.
 * Returns `true` if motion became active, `false` if cleared, or `null` if no motion event was present.
 */
export function parseOnvifMotionEvents(xml: string): boolean | null {
  const ev = parseOnvifDetectionEvent(xml);
  return ev ? ev.active : null;
}

const eventsUriCache = new Map<string, string>();

async function resolveEventsUri(
  cam: { host: string; port: number; eventsUri?: string | null; username: string; password: string },
  offset: number,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (cam.eventsUri) return cam.eventsUri;
  const key = `${cam.host}:${cam.port}`;
  if (eventsUriCache.has(key)) return eventsUriCache.get(key)!;
  const deviceUrl = `http://${cam.host}:${cam.port}/onvif/device_service`;
  try {
    const capXml = await soapRequest(
      deviceUrl,
      '<tds:GetCapabilities><tds:Category>Events</tds:Category></tds:GetCapabilities>',
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      offset,
    );
    const evSec = matchSection(capXml, 'Events');
    const discovered = normalizeXAddr(evSec ? matchTag(evSec, 'XAddr') : null, cam.host, cam.port);
    if (discovered) {
      eventsUriCache.set(key, discovered);
      return discovered;
    }
  } catch {
    /* fallback below */
  }
  const fallback = `http://${cam.host}:${cam.port}/onvif/event_service`;
  return fallback;
}

/** Creates an ONVIF PullPoint event subscription and returns its normalized subscription URI. */
export async function onvifCreatePullPoint(
  cam: { host: string; port: number; eventsUri?: string | null; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const deviceUrl = `http://${cam.host}:${cam.port}/onvif/device_service`;
  const offset = await getCameraTimeOffset(deviceUrl, fetchImpl);
  const eventsUrl = await resolveEventsUri(cam, offset, fetchImpl);
  const body = '<tev:CreatePullPointSubscription><tev:InitialTerminationTime>PT10M</tev:InitialTerminationTime></tev:CreatePullPointSubscription>';
  const wsaHeader = `<wsa:Action>http://www.onvif.org/ver10/events/wsdl/EventPortType/CreatePullPointSubscriptionRequest</wsa:Action><wsa:MessageID>urn:uuid:${randomUUID()}</wsa:MessageID><wsa:To>${xmlEscape(eventsUrl)}</wsa:To>`;
  let xml: string;
  try {
    xml = await soapRequest(eventsUrl, body, cam.username, cam.password, fetchImpl, 8000, offset, wsaHeader);
  } catch {
    // Fallback without WS-Addressing headers for simpler cameras
    xml = await soapRequest(eventsUrl, body, cam.username, cam.password, fetchImpl, 8000, offset, '');
  }
  const subRef = matchSection(xml, 'SubscriptionReference') ?? xml;
  const addr = matchTag(subRef, 'Address');
  const normalized = normalizeXAddr(addr, cam.host, cam.port);
  if (!normalized) throw new Error('ONVIF no_pullpoint_address');
  return normalized;
}

/** Pulls pending ONVIF events from a PullPoint subscription (long-poll up to `timeoutSec` seconds). */
export async function onvifPullMessages(
  subscriptionUri: string,
  username: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
  timeoutSec = 5,
): Promise<{ motion: boolean | null; kind: OnvifMotionKind | null; topic: string | null; rawCount: number; rawTopic: string | null }> {
  const offset = await ensureOffsetFor(subscriptionUri, fetchImpl);
  const body = `<tev:PullMessages><tev:Timeout>PT${timeoutSec}S</tev:Timeout><tev:MessageLimit>10</tev:MessageLimit></tev:PullMessages>`;
  const wsaHeader = `<wsa:Action>http://www.onvif.org/ver10/events/wsdl/PullPointSubscription/PullMessagesRequest</wsa:Action><wsa:MessageID>urn:uuid:${randomUUID()}</wsa:MessageID><wsa:To>${xmlEscape(subscriptionUri)}</wsa:To>`;
  let xml: string;
  try {
    xml = await soapRequest(subscriptionUri, body, username, password, fetchImpl, (timeoutSec + 6) * 1000, offset, wsaHeader);
  } catch {
    xml = await soapRequest(subscriptionUri, body, username, password, fetchImpl, (timeoutSec + 6) * 1000, offset, '');
  }
  const msgBlocks = [...xml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?NotificationMessage\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?NotificationMessage>/gi)];
  const rawTopic = msgBlocks.length > 0 ? matchTag(msgBlocks[msgBlocks.length - 1][1], 'Topic') : null;
  const ev = parseOnvifDetectionEvent(xml);
  return {
    motion: ev ? ev.active : null,
    kind: ev ? ev.kind : null,
    topic: ev?.topic ?? null,
    rawCount: msgBlocks.length,
    rawTopic,
  };
}

/** Cleanly unsubscribes from an ONVIF PullPoint subscription (best-effort). */
export async function onvifUnsubscribe(
  subscriptionUri: string,
  username: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  try {
    const offset = cachedOffsetFor(subscriptionUri);
    const extraHeader = `<wsa:Action s:mustUnderstand="1">http://docs.oasis-open.org/wsn/bw-2/SubscriptionManager/UnsubscribeRequest</wsa:Action><wsa:To s:mustUnderstand="1">${xmlEscape(subscriptionUri)}</wsa:To>`;
    await soapRequest(subscriptionUri, '<wsnt:Unsubscribe/>', username, password, fetchImpl, 3000, offset, extraHeader);
  } catch {
    /* best effort */
  }
}

export interface OnvifRecordingClip {
  token: string;
  start: string;
  end: string;
  source?: string;
}

export interface OnvifRecordingsResult {
  supported: boolean;
  summary: { from: string | null; until: string | null; count: number } | null;
  clips: OnvifRecordingClip[];
}

const profileGUriCache = new Map<string, { searchUri: string; replayUri: string } | null>();

/** Discovers ONVIF Profile G Search and Replay service XAddrs via GetServices / GetCapabilities. */
export async function resolveProfileGUris(
  cam: { host: string; port: number; username: string; password: string },
  fetchImpl: typeof fetch = fetch,
  skipCache = false,
): Promise<{ searchUri: string; replayUri: string } | null> {
  const key = `${cam.host}:${cam.port}`;
  if (!skipCache && profileGUriCache.has(key)) return profileGUriCache.get(key)!;
  const deviceUrl = `http://${cam.host}:${cam.port}/onvif/device_service`;
  const offset = await getCameraTimeOffset(deviceUrl, fetchImpl);
  let searchUri: string | null = null;
  let replayUri: string | null = null;

  try {
    const svcXml = await soapRequest(
      deviceUrl,
      '<tds:GetServices><tds:IncludeCapability>false</tds:IncludeCapability></tds:GetServices>',
      cam.username,
      cam.password,
      fetchImpl,
      5000,
      offset,
    );
    const services = [...svcXml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?Service\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?Service>/gi)];
    for (const s of services) {
      const ns = matchTag(s[1], 'Namespace') ?? '';
      const xaddr = normalizeXAddr(matchTag(s[1], 'XAddr'), cam.host, cam.port);
      if (!xaddr) continue;
      if (/\/search\/wsdl/i.test(ns)) searchUri = xaddr;
      else if (/\/replay\/wsdl/i.test(ns)) replayUri = xaddr;
    }
  } catch {
    /* fallback to GetCapabilities */
  }

  if (!searchUri || !replayUri) {
    try {
      const capXml = await soapRequest(
        deviceUrl,
        '<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>',
        cam.username,
        cam.password,
        fetchImpl,
        5000,
        offset,
      );
      const searchSec = matchSection(capXml, 'Search');
      const replaySec = matchSection(capXml, 'Replay');
      if (!searchUri && searchSec) searchUri = normalizeXAddr(matchTag(searchSec, 'XAddr'), cam.host, cam.port);
      if (!replayUri && replaySec) replayUri = normalizeXAddr(matchTag(replaySec, 'XAddr'), cam.host, cam.port);
    } catch {
      /* ignore */
    }
  }

  const res = searchUri && replayUri ? { searchUri, replayUri } : null;
  profileGUriCache.set(key, res);
  return res;
}

/** Lists SD card recordings available via ONVIF Profile G (Search service). */
export async function onvifGetRecordings(
  cam: { host: string; port: number; username: string; password: string },
  opts: { fromIso?: string; untilIso?: string } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<OnvifRecordingsResult> {
  const uris = await resolveProfileGUris(cam, fetchImpl);
  if (!uris) return { supported: false, summary: null, clips: [] };
  const offset = await ensureOffsetFor(uris.searchUri, fetchImpl);

  let summary: { from: string | null; until: string | null; count: number } | null = null;
  try {
    const sumXml = await soapRequest(uris.searchUri, '<tse:GetRecordingSummary/>', cam.username, cam.password, fetchImpl, 6000, offset);
    summary = {
      from: matchTag(sumXml, 'DataFrom'),
      until: matchTag(sumXml, 'DataUntil'),
      count: Number(matchTag(sumXml, 'NumberRecordings') ?? 0) || 0,
    };
  } catch {
    /* some cameras skip GetRecordingSummary */
  }

  const clips: OnvifRecordingClip[] = [];
  try {
    const findXml = await soapRequest(
      uris.searchUri,
      `<tse:FindRecordings>
        <tse:Scope/>
        <tse:MaxMatches>30</tse:MaxMatches>
        <tse:KeepAliveTime>PT15S</tse:KeepAliveTime>
      </tse:FindRecordings>`,
      cam.username,
      cam.password,
      fetchImpl,
      6000,
      offset,
    );
    const searchToken = matchTag(findXml, 'SearchToken');
    if (searchToken) {
      const resXml = await soapRequest(
        uris.searchUri,
        `<tse:GetRecordingSearchResults>
          <tse:SearchToken>${xmlEscape(searchToken)}</tse:SearchToken>
          <tse:MinResults>1</tse:MinResults>
          <tse:MaxResults>30</tse:MaxResults>
          <tse:WaitTime>PT3S</tse:WaitTime>
        </tse:GetRecordingSearchResults>`,
        cam.username,
        cam.password,
        fetchImpl,
        6000,
        offset,
      );
      const blocks = [...resXml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?RecordingInformation\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?RecordingInformation>/gi)];
      for (const b of blocks) {
        const body = b[1];
        const token = matchTag(body, 'RecordingToken');
        const start = matchTag(body, 'EarliestRecording') ?? opts.fromIso ?? summary?.from;
        const end = matchTag(body, 'LatestRecording') ?? opts.untilIso ?? summary?.until;
        const source = matchTag(body, 'Name') ?? undefined;
        if (token && start && end) {
          clips.push({ token, start, end, source });
        }
      }
      // Best-effort close search session
      void soapRequest(
        uris.searchUri,
        `<tse:EndSearch><tse:SearchToken>${xmlEscape(searchToken)}</tse:SearchToken></tse:EndSearch>`,
        cam.username,
        cam.password,
        fetchImpl,
        2000,
        offset,
      ).catch(() => undefined);
    }
  } catch {
    /* ignore if FindRecordings fails */
  }

  // Filter by requested day/range if provided
  const filtered =
    opts.fromIso || opts.untilIso
      ? clips.filter((c) => {
          const cs = Date.parse(c.start);
          const ce = Date.parse(c.end);
          const fs = opts.fromIso ? Date.parse(opts.fromIso) : -Infinity;
          const fu = opts.untilIso ? Date.parse(opts.untilIso) : Infinity;
          if (!Number.isFinite(cs) || !Number.isFinite(ce)) return true;
          return ce >= fs && cs <= fu;
        })
      : clips;

  return { supported: true, summary, clips: filtered.reverse() };
}

/** Fetches the RTSP Replay URI for an ONVIF Profile G recording token. */
export async function onvifGetReplayUri(
  cam: { host: string; port: number; username: string; password: string },
  recordingToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const uris = await resolveProfileGUris(cam, fetchImpl);
  if (!uris) throw new Error('ONVIF profile_g_unsupported');
  const offset = await ensureOffsetFor(uris.replayUri, fetchImpl);
  const xml = await soapRequest(
    uris.replayUri,
    `<trp:GetReplayUri>
      <trp:StreamSetup>
        <tt:Stream>RTP-Unicast</tt:Stream>
        <tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport>
      </trp:StreamSetup>
      <trp:RecordingToken>${xmlEscape(recordingToken)}</trp:RecordingToken>
    </trp:GetReplayUri>`,
    cam.username,
    cam.password,
    fetchImpl,
    6000,
    offset,
  );
  const uri = matchTag(xml, 'Uri');
  if (!uri) throw new Error('ONVIF no_replay_uri');
  return uri;
}
