import { describe, expect, it } from 'vitest';
import { listOnvifCameras, setOnvifCamerasMotionAlerts, upsertOnvifCamera } from '../src/casa/onvif-store.js';
import { runRuleAction } from '../src/rules/actions.js';
import { ruleProblems } from '../src/rules/support.js';
import { defaultTemplates } from '../src/rules/templates.js';
import { makeApp } from './helpers.js';

describe('camera_motion automation action & templates', () => {
  it('toggles motionAlerts only on indoor cameras while leaving outdoor untouched', async () => {
    const { app, deps } = await makeApp();
    try {
      const indoor = upsertOnvifCamera(deps.db, deps.config.secretKey, {
        name: 'Salón',
        host: '192.168.1.60',
        outdoor: false,
        motionAlerts: false,
        enabled: true,
      });
      const outdoor = upsertOnvifCamera(deps.db, deps.config.secretKey, {
        name: 'Jardín',
        host: '192.168.1.61',
        outdoor: true,
        motionAlerts: true,
        enabled: true,
      });

      const okArm = await runRuleAction(
        deps,
        { type: 'camera_motion', cameraMotion: { scope: 'indoor', enabled: true } },
        { ruleId: 'r1', ruleName: 'Armar interior', vars: {}, casa: null },
      );
      expect(okArm).toBe(true);

      let cams = listOnvifCameras(deps.db);
      expect(cams.find((c) => c.id === indoor.id)?.motionAlerts).toBe(true);
      expect(cams.find((c) => c.id === outdoor.id)?.motionAlerts).toBe(true);

      const okDisarm = await runRuleAction(
        deps,
        { type: 'camera_motion', cameraMotion: { scope: 'indoor', enabled: false } },
        { ruleId: 'r2', ruleName: 'Desarmar interior', vars: {}, casa: null },
      );
      expect(okDisarm).toBe(true);

      cams = listOnvifCameras(deps.db);
      expect(cams.find((c) => c.id === indoor.id)?.motionAlerts).toBe(false);
      expect(cams.find((c) => c.id === outdoor.id)?.motionAlerts).toBe(true);

      // Single-camera scope
      const single = setOnvifCamerasMotionAlerts(deps.db, { scope: 'camera', cameraId: outdoor.id, enabled: false });
      expect(single.matched).toBe(1);
      expect(single.changed).toBe(1);
      expect(listOnvifCameras(deps.db).find((c) => c.id === outdoor.id)?.motionAlerts).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('provides valid arm/disarm indoor camera templates with Telegram notifications', () => {
    const tpls = defaultTemplates();
    const arm = tpls.find((x) => x.id === 'tpl-indoor-motion-arm');
    const disarm = tpls.find((x) => x.id === 'tpl-indoor-motion-disarm');
    expect(arm).toBeDefined();
    expect(disarm).toBeDefined();
    expect(ruleProblems(arm!)).toEqual([]);
    expect(ruleProblems(disarm!)).toEqual([]);
    expect(arm!.triggers[0]?.event).toBe('everyone_left');
    expect(arm!.actions.some((a) => a.type === 'camera_motion' && a.cameraMotion?.scope === 'indoor' && a.cameraMotion?.enabled === true)).toBe(true);
    expect(arm!.actions.some((a) => a.type === 'telegram')).toBe(true);
    expect(disarm!.triggers[0]?.event).toBe('someone_home');
    expect(disarm!.actions.some((a) => a.type === 'camera_motion' && a.cameraMotion?.scope === 'indoor' && a.cameraMotion?.enabled === false)).toBe(true);
    expect(disarm!.actions.some((a) => a.type === 'telegram')).toBe(true);
  });
});
