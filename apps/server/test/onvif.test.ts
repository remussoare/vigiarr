import { describe, expect, it } from 'vitest';
import { probeOnvifCamera, onvifPtzMove, onvifPtzStop, onvifPtzGetPresets, onvifPtzGotoPreset, parseOnvifDetectionEvent, parseOnvifMotionEvents, xmlSupportsZoom } from '../src/casa/onvif-client.js';
import { buildAuthenticatedRtsp, deleteOnvifCamera, getOnvifCamera, listOnvifCameras, upsertOnvifCamera } from '../src/casa/onvif-store.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { sendTelegramPhoto } from '../src/notifications/telegram.js';
import { makeApp } from './helpers.js';
import { ADMIN_PASS, adminCookie } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';

function fakeOnvifFetch() {
  const calls: Array<{ url: string; body: string }> = [];
  const fn = (async (url: string, init?: RequestInit) => {
    const body = String(init?.body ?? '');
    calls.push({ url: String(url), body });
    if (body.includes('GetCapabilities')) {
      return new Response(
        `<s:Envelope><s:Body><tds:GetCapabilitiesResponse><tds:Capabilities>
          <tt:Media><tt:XAddr>http://192.168.1.50:80/onvif/media_service</tt:XAddr></tt:Media>
          <tt:PTZ><tt:XAddr>http://192.168.1.50:80/onvif/ptz_service</tt:XAddr></tt:PTZ>
          <tt:Imaging><tt:XAddr>http://192.168.1.50:80/onvif/imaging_service</tt:XAddr></tt:Imaging>
        </tds:Capabilities></tds:GetCapabilitiesResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }
    if (body.includes('GetDeviceInformation')) {
      return new Response(
        `<s:Envelope><s:Body><tds:GetDeviceInformationResponse>
          <tds:Manufacturer>Reolink</tds:Manufacturer>
          <tds:Model>RLC-823A</tds:Model>
        </tds:GetDeviceInformationResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }
    if (body.includes('GetProfiles')) {
      return new Response(
        `<s:Envelope><s:Body><trt:GetProfilesResponse>
          <trt:Profiles token="profile_sub"><tt:VideoEncoderConfiguration><tt:Resolution><tt:Width>640</tt:Width></tt:Resolution></tt:VideoEncoderConfiguration></trt:Profiles>
          <trt:Profiles token="profile_main"><tt:VideoEncoderConfiguration><tt:Resolution><tt:Width>3840</tt:Width></tt:Resolution></tt:VideoEncoderConfiguration><tt:PTZConfiguration token="ptz1"/></trt:Profiles>
        </trt:GetProfilesResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }
    if (body.includes('GetStreamUri')) {
      const isSub = body.includes('profile_sub');
      return new Response(
        `<s:Envelope><s:Body><trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://192.168.1.50:554/${isSub ? 'h264Preview_01_sub' : 'h264Preview_01_main'}</tt:Uri></trt:MediaUri></trt:GetStreamUriResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }
    if (body.includes('GetSnapshotUri')) {
      return new Response(
        `<s:Envelope><s:Body><trt:GetSnapshotUriResponse><trt:MediaUri><tt:Uri>http://192.168.1.50/snap.jpg</tt:Uri></trt:MediaUri></trt:GetSnapshotUriResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }
    if (body.includes('GetNodes')) {
      return new Response(
        `<s:Envelope><s:Body><tptz:GetNodesResponse><tptz:PTZNode>
          <tt:SupportedPTZSpaces>
            <tt:ContinuousZoomVelocitySpace><tt:URI>http://www.onvif.org/ver10/tptz/ZoomSpaces/VelocityGenericSpace</tt:URI><tt:XRange><tt:Min>-1</tt:Min><tt:Max>1</tt:Max></tt:XRange></tt:ContinuousZoomVelocitySpace>
          </tt:SupportedPTZSpaces>
        </tptz:PTZNode></tptz:GetNodesResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }
    if (body.includes('GetPresets')) {
      return new Response(
        `<s:Envelope><s:Body><tptz:GetPresetsResponse>
          <tptz:Preset token="1"><tt:Name>Entrada</tt:Name></tptz:Preset>
          <tptz:Preset token="2"><tt:Name>Garaje</tt:Name></tptz:Preset>
        </tptz:GetPresetsResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }
    if (body.includes('SetPreset')) {
      return new Response(`<s:Envelope><s:Body><tptz:SetPresetResponse><tptz:PresetToken>3</tptz:PresetToken></tptz:SetPresetResponse></s:Body></s:Envelope>`, { status: 200 });
    }
    if (body.includes('GetVideoSources')) {
      return new Response(`<s:Envelope><s:Body><trt:GetVideoSourcesResponse><trt:VideoSources token="vs_1"/></trt:GetVideoSourcesResponse></s:Body></s:Envelope>`, { status: 200 });
    }
    if (body.includes('GetImagingSettings')) {
      return new Response(`<s:Envelope><s:Body><timg:GetImagingSettingsResponse><timg:ImagingSettings><tt:IrCutFilter>AUTO</tt:IrCutFilter></timg:ImagingSettings></timg:GetImagingSettingsResponse></s:Body></s:Envelope>`, { status: 200 });
    }
    if (body.includes('SystemReboot')) {
      return new Response(`<s:Envelope><s:Body><tds:SystemRebootResponse><tds:Message>Rebooting in 5s</tds:Message></tds:SystemRebootResponse></s:Body></s:Envelope>`, { status: 200 });
    }
    if (
      body.includes('ContinuousMove') ||
      body.includes('Stop') ||
      body.includes('GotoPreset') ||
      body.includes('RemovePreset') ||
      body.includes('GotoHomePosition') ||
      body.includes('SetHomePosition') ||
      body.includes('SetImagingSettings')
    ) {
      return new Response('<s:Envelope><s:Body><tptz:Response/></s:Body></s:Envelope>', { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe('ONVIF Profile S & PTZ client', () => {
  it('probes capabilities, device info, main/sub RTSP, snapshot and PTZ', async () => {
    const { fn } = fakeOnvifFetch();
    const res = await probeOnvifCamera({ host: '192.168.1.50', port: 80, username: 'admin', password: 'secret' }, fn);
    expect(res).toEqual({
      manufacturer: 'Reolink',
      model: 'RLC-823A',
      profileToken: 'profile_main',
      rtspMain: 'rtsp://192.168.1.50:554/h264Preview_01_main',
      rtspSub: 'rtsp://192.168.1.50:554/h264Preview_01_sub',
      snapshotUri: 'http://192.168.1.50/snap.jpg',
      ptzUri: 'http://192.168.1.50/onvif/ptz_service',
      ptzSupported: true,
      zoomSupported: true,
      eventsUri: null,
      profileGSupported: false,
    });
  });

  it('sends PTZ ContinuousMove, Stop, GetPresets and GotoPreset', async () => {
    const { fn, calls } = fakeOnvifFetch();
    const cam = { ptzUri: 'http://192.168.1.50:80/onvif/ptz_service', profileToken: 'profile_main', username: 'admin', password: 'secret' };
    await onvifPtzMove(cam, { pan: 0.5, tilt: -0.25 }, fn);
    await onvifPtzStop(cam, fn);
    const presets = await onvifPtzGetPresets(cam, fn);
    await onvifPtzGotoPreset(cam, '1', fn);
    expect(presets).toEqual([{ token: '1', name: 'Entrada' }, { token: '2', name: 'Garaje' }]);
    expect(calls.some((c) => c.body.includes('ContinuousMove') && c.body.includes('x="0.50" y="-0.25"'))).toBe(true);
    expect(calls.some((c) => c.body.includes('GotoPreset') && c.body.includes('PresetToken>1<'))).toBe(true);
  });

  it('injects RTSP credentials cleanly', () => {
    expect(buildAuthenticatedRtsp('rtsp://192.168.1.50:554/stream1', 'admin', 'p@ss')).toBe('rtsp://admin:p%40ss@192.168.1.50:554/stream1');
  });
});

describe('ONVIF store & routes', () => {
  it('saves encrypted camera, exposes it in casa state, handles PTZ and deletes cleanly', async () => {
    const { fn } = fakeOnvifFetch();
    const { app, deps } = await makeApp({ onvifFetch: fn });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // Direct store encryption check
    const saved = upsertOnvifCamera(deps.db, deps.config.secretKey, {
      name: 'Entrada',
      host: '192.168.1.50',
      port: 80,
      username: 'admin',
      password: 'secret',
      outdoor: true,
    });
    expect(saved.hasPassword).toBe(true);
    expect(getOnvifCamera(deps.db, deps.config.secretKey, saved.id)?.password).toBe('secret');
    expect(listOnvifCameras(deps.db)).toHaveLength(1);
    deleteOnvifCamera(deps.db, saved.id);

    // Create via admin route (auto-probes ONVIF)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/casa/onvif',
      headers: { cookie },
      payload: { name: 'Jardín', host: '192.168.1.50', port: 80, username: 'admin', password: 'secret', outdoor: true },
    });
    expect(createRes.statusCode).toBe(200);
    const cam = createRes.json();
    expect(cam.ptzSupported).toBe(true);
    expect(cam.model).toBe('RLC-823A');

    // Appears in /api/casa even without Home Assistant
    const stateRes = await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie } });
    expect(stateRes.statusCode).toBe(200);
    const state = stateRes.json();
    expect(state.status).toBe('connected');
    expect(state.devices[cam.id]).toMatchObject({ kind: 'camera', name: 'Jardín', attrs: { ptz: true, source: 'onvif', outdoor: true } });

    // PTZ presets & zoomSupported & move
    const presetsRes = await app.inject({ method: 'GET', url: `/api/casa/camera/${encodeURIComponent(cam.id)}/ptz/presets`, headers: { cookie } });
    expect(presetsRes.statusCode).toBe(200);
    expect(presetsRes.json().presets).toHaveLength(2);
    expect(presetsRes.json().zoomSupported).toBe(true);

    // Simulated ONVIF motion event updates casaState and emits an alert
    deps.onvifMotion!.setMotion(cam.id, true);
    const stateMotion = (await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie } })).json();
    expect(stateMotion.devices[cam.id].attrs.motion).toBe(true);
    const summary = await evaluateAlerts(deps);
    expect(summary.alerts.some((a) => a.id === `casa:onvif:motion:${cam.id}`)).toBe(true);
    deps.onvifMotion!.setMotion(cam.id, false);

    const moveRes = await app.inject({
      method: 'POST',
      url: `/api/casa/camera/${encodeURIComponent(cam.id)}/ptz`,
      headers: { cookie },
      payload: { action: 'move', pan: 0.5 },
    });
    expect(moveRes.statusCode).toBe(200);

    // Set/Remove preset & Home
    const setPresetRes = await app.inject({
      method: 'POST',
      url: `/api/casa/camera/${encodeURIComponent(cam.id)}/ptz`,
      headers: { cookie },
      payload: { action: 'set_preset', name: 'Puerta' },
    });
    expect(setPresetRes.statusCode).toBe(200);
    expect(setPresetRes.json().token).toBe('3');

    const homeRes = await app.inject({
      method: 'POST',
      url: `/api/casa/camera/${encodeURIComponent(cam.id)}/ptz`,
      headers: { cookie },
      payload: { action: 'goto_home' },
    });
    expect(homeRes.statusCode).toBe(200);

    // Imaging IR get & set
    const imgGet = await app.inject({ method: 'GET', url: `/api/casa/camera/${encodeURIComponent(cam.id)}/imaging`, headers: { cookie } });
    expect(imgGet.statusCode).toBe(200);
    expect(imgGet.json()).toEqual({ supported: true, irMode: 'AUTO' });

    const imgSet = await app.inject({
      method: 'POST',
      url: `/api/casa/camera/${encodeURIComponent(cam.id)}/imaging`,
      headers: { cookie },
      payload: { irMode: 'OFF' },
    });
    expect(imgSet.statusCode).toBe(200);
    expect(imgSet.json()).toEqual({ ok: true, irMode: 'OFF' });

    // Remote reboot
    const rebootRes = await app.inject({ method: 'POST', url: `/api/admin/casa/onvif/${encodeURIComponent(cam.id)}/reboot`, headers: { cookie } });
    expect(rebootRes.statusCode).toBe(200);
    expect(rebootRes.json().message).toBe('Rebooting in 5s');

    // Delete
    const delRes = await app.inject({ method: 'DELETE', url: `/api/admin/casa/onvif/${encodeURIComponent(cam.id)}`, headers: { cookie } });
    expect(delRes.statusCode).toBe(200);
    await app.close();
  });

  it('xmlSupportsZoom distinguishes PTZ with optical zoom from PT-only cameras', () => {
    const withZoom = `<tptz:GetNodesResponse><tt:ContinuousZoomVelocitySpace><tt:XRange><tt:Min>-1</tt:Min><tt:Max>1</tt:Max></tt:XRange></tt:ContinuousZoomVelocitySpace></tptz:GetNodesResponse>`;
    const ptOnly = `<tptz:GetNodesResponse><tt:ContinuousPanTiltVelocitySpace><tt:XRange><tt:Min>-1</tt:Min><tt:Max>1</tt:Max></tt:XRange></tt:ContinuousPanTiltVelocitySpace></tptz:GetNodesResponse>`;
    const zeroRange = `<tptz:GetNodesResponse><tt:ContinuousZoomVelocitySpace><tt:XRange><tt:Min>0</tt:Min><tt:Max>0</tt:Max></tt:XRange></tt:ContinuousZoomVelocitySpace></tptz:GetNodesResponse>`;
    expect(xmlSupportsZoom(withZoom)).toBe(true);
    expect(xmlSupportsZoom(ptOnly)).toBe(false);
    expect(xmlSupportsZoom(zeroRange)).toBe(false);
  });

  it('parseOnvifMotionEvents parses active, cleared and unrelated ONVIF events', () => {
    const activeXml = `<tev:PullMessagesResponse><wsnt:NotificationMessage><wsnt:Topic>tns1:RuleEngine/CellMotionDetector/Motion</wsnt:Topic><wsnt:Message><tt:Message><tt:Data><tt:SimpleItem Name="IsMotion" Value="true"/></tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage></tev:PullMessagesResponse>`;
    const clearedXml = `<tev:PullMessagesResponse><wsnt:NotificationMessage><wsnt:Topic>tns1:VideoSource/MotionAlarm</wsnt:Topic><wsnt:Message><tt:Message><tt:Data><tt:SimpleItem Name="State" Value="false"/></tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage></tev:PullMessagesResponse>`;
    const unrelatedXml = `<tev:PullMessagesResponse><wsnt:NotificationMessage><wsnt:Topic>tns1:Device/Trigger/DigitalInput</wsnt:Topic><wsnt:Message><tt:Message><tt:Data><tt:SimpleItem Name="LogicalState" Value="true"/></tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage></tev:PullMessagesResponse>`;
    expect(parseOnvifMotionEvents(activeXml)).toBe(true);
    expect(parseOnvifMotionEvents(clearedXml)).toBe(false);
    expect(parseOnvifMotionEvents(unrelatedXml)).toBe(null);

    const personXml = `<tev:PullMessagesResponse><wsnt:NotificationMessage><wsnt:Topic>tns1:RuleEngine/MyRuleDetector/People</wsnt:Topic><wsnt:Message><tt:Message><tt:Data><tt:SimpleItem Name="State" Value="true"/></tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage></tev:PullMessagesResponse>`;
    const vehicleXml = `<tev:PullMessagesResponse><wsnt:NotificationMessage><wsnt:Topic>tns1:RuleEngine/VehicleDetector/Vehicle</wsnt:Topic><wsnt:Message><tt:Message><tt:Data><tt:SimpleItem Name="Active" Value="true"/></tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage></tev:PullMessagesResponse>`;
    const tamperXml = `<tev:PullMessagesResponse><wsnt:NotificationMessage><wsnt:Topic>tns1:RuleEngine/TamperDetector/Tamper</wsnt:Topic><wsnt:Message><tt:Message><tt:Data><tt:SimpleItem Name="IsTamper" Value="true"/></tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage></tev:PullMessagesResponse>`;
    expect(parseOnvifDetectionEvent(personXml)).toMatchObject({ active: true, kind: 'person' });
    expect(parseOnvifDetectionEvent(vehicleXml)).toMatchObject({ active: true, kind: 'vehicle' });
    expect(parseOnvifDetectionEvent(tamperXml)).toMatchObject({ active: true, kind: 'tamper' });
  });

  it('sendTelegramPhoto posts multipart photo with caption to Telegram sendPhoto API', async () => {
    let calledUrl = '';
    let calledBody: unknown = null;
    const mockFetch = (async (url: string, init?: RequestInit) => {
      calledUrl = String(url);
      calledBody = init?.body;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await sendTelegramPhoto(
      { enabled: true, botToken: '123:ABC', chatId: '999', minLevel: 'aviso' },
      { id: 'casa:onvif:motion:onvif:1', level: 'aviso', source: 'casa', title: 'Movimiento: Calle', detail: 'Se ha detectado movimiento.', timestamp: Date.now(), icon: 'directions_run' },
      { body: Buffer.from([0xff, 0xd8, 0xff]), contentType: 'image/jpeg' },
      { fetchImpl: mockFetch },
    );
    expect(res.ok).toBe(true);
    expect(calledUrl).toBe('https://api.telegram.org/bot123:ABC/sendPhoto');
    expect(calledBody).toBeInstanceOf(FormData);
  });

  it('onvifGetRecordings discovers Profile G recordings via Search & Replay services', async () => {
    const { onvifGetRecordings, onvifGetReplayUri } = await import('../src/casa/onvif-client.js');
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      const body = String(init?.body ?? '');
      if (body.includes('GetServices')) {
        return new Response(
          `<s:Envelope><s:Body><tds:GetServicesResponse>
            <tds:Service><tds:Namespace>http://www.onvif.org/ver10/search/wsdl</tds:Namespace><tds:XAddr>http://192.168.1.90:80/onvif/search_service</tds:XAddr></tds:Service>
            <tds:Service><tds:Namespace>http://www.onvif.org/ver10/replay/wsdl</tds:Namespace><tds:XAddr>http://192.168.1.90:80/onvif/replay_service</tds:XAddr></tds:Service>
          </tds:GetServicesResponse></s:Body></s:Envelope>`,
          { status: 200 },
        );
      }
      if (body.includes('GetRecordingSummary')) {
        return new Response(
          `<s:Envelope><s:Body><tse:GetRecordingSummaryResponse><tse:Summary>
            <tt:DataFrom>2026-12-22T00:00:00Z</tt:DataFrom>
            <tt:DataUntil>2026-12-23T23:59:59Z</tt:DataUntil>
            <tt:NumberRecordings>1</tt:NumberRecordings>
          </tse:Summary></tse:GetRecordingSummaryResponse></s:Body></s:Envelope>`,
          { status: 200 },
        );
      }
      if (body.includes('FindRecordings')) {
        return new Response(`<s:Envelope><s:Body><tse:FindRecordingsResponse><tse:SearchToken>srch_1</tse:SearchToken></tse:FindRecordingsResponse></s:Body></s:Envelope>`, { status: 200 });
      }
      if (body.includes('GetRecordingSearchResults')) {
        return new Response(
          `<s:Envelope><s:Body><tse:GetRecordingSearchResultsResponse><tse:ResultList>
            <tt:RecordingInformation>
              <tt:RecordingToken>rec_sd_1</tt:RecordingToken>
              <tt:Source><tt:Name>SD Card</tt:Name></tt:Source>
              <tt:EarliestRecording>2026-12-23T10:00:00Z</tt:EarliestRecording>
              <tt:LatestRecording>2026-12-23T20:00:00Z</tt:LatestRecording>
            </tt:RecordingInformation>
          </tse:ResultList></tse:GetRecordingSearchResultsResponse></s:Body></s:Envelope>`,
          { status: 200 },
        );
      }
      if (body.includes('GetReplayUri')) {
        return new Response(`<s:Envelope><s:Body><trp:GetReplayUriResponse><trp:Uri>rtsp://192.168.1.90:554/playback/rec_sd_1</trp:Uri></trp:GetReplayUriResponse></s:Body></s:Envelope>`, { status: 200 });
      }
      return new Response('<s:Envelope><s:Body/></s:Envelope>', { status: 200 });
    }) as unknown as typeof fetch;

    const cam = { host: '192.168.1.90', port: 80, username: 'admin', password: 'secret' };
    const rec = await onvifGetRecordings(cam, {}, mockFetch);
    expect(rec.supported).toBe(true);
    expect(rec.summary?.count).toBe(1);
    expect(rec.clips).toEqual([{ token: 'rec_sd_1', start: '2026-12-23T10:00:00Z', end: '2026-12-23T20:00:00Z', source: 'SD Card' }]);
    const replayUri = await onvifGetReplayUri(cam, 'rec_sd_1', mockFetch);
    expect(replayUri).toBe('rtsp://192.168.1.90:554/playback/rec_sd_1');
  });

  it('ONVIF detection events: list with storageBytes, delete single, and clear all', async () => {
    const { app, deps } = await makeApp();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    const { onvifEvents } = await import('../src/db/schema.js');
    const now = Date.now();
    const e1 = deps.db
      .insert(onvifEvents)
      .values({ cameraId: 'onvif:1', cameraName: 'Calle', kind: 'person', topic: null, photoFile: null, clipFile: null, createdAt: now - 1000 })
      .returning()
      .get();
    deps.db
      .insert(onvifEvents)
      .values({ cameraId: 'onvif:2', cameraName: 'Jardin', kind: 'vehicle', topic: null, photoFile: null, clipFile: null, createdAt: now })
      .run();

    const listRes = await app.inject({ method: 'GET', url: '/api/casa/camera-events', headers: { cookie } });
    expect(listRes.statusCode).toBe(200);
    const body = listRes.json() as { events: Array<{ id: number; cameraName: string }>; storageBytes: number };
    expect(body.events).toHaveLength(2);
    expect(typeof body.storageBytes).toBe('number');

    const delOne = await app.inject({ method: 'DELETE', url: `/api/casa/camera-events/${e1.id}`, headers: { cookie } });
    expect(delOne.statusCode).toBe(200);

    const clearRes = await app.inject({ method: 'DELETE', url: '/api/casa/camera-events', headers: { cookie } });
    expect(clearRes.statusCode).toBe(200);
    expect(clearRes.json().removed).toBe(1);

    const after = await app.inject({ method: 'GET', url: '/api/casa/camera-events', headers: { cookie } });
    expect(after.json().events).toHaveLength(0);
  });

  it('GET /api/admin/server/backup returns a valid SQLite database file', async () => {
    const { app, deps } = await makeApp();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    const res = await app.inject({ method: 'GET', url: '/api/admin/server/backup', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/vigiarr-backup-\d{4}-\d{2}-\d{2}\.db/);
    expect(res.rawPayload.subarray(0, 16).toString('utf8')).toBe('SQLite format 3\0');
  });

  it('GET /api/ui-defaults exposes Home & Media display settings to family users', async () => {
    const { app, deps } = await makeApp();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const adminC = await adminCookie(app);
    await app.inject({
      method: 'PUT',
      url: '/api/admin/settings',
      headers: { cookie: adminC },
      payload: { casaHomeTitle: 'Mi Casa', casaRoomsCols: 4 },
    });
    await createUser(deps.db, { username: 'fam', password: ADMIN_PASS, role: 'family' });
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'fam', password: ADMIN_PASS },
    });
    const famCookie = login.headers['set-cookie'] as string;
    const uiRes = await app.inject({ method: 'GET', url: '/api/ui-defaults', headers: { cookie: famCookie } });
    expect(uiRes.statusCode).toBe(200);
    expect(uiRes.json().casaHomeTitle).toBe('Mi Casa');
    expect(uiRes.json().casaRoomsCols).toBe(4);
  });
});
