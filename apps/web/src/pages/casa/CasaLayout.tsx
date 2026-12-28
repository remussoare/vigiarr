import { lazy, Suspense } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { PublicUser } from '@vigiarr/shared';
import { PorTipo } from './PorTipo';
import { useCasa } from './useCasa';
import { NavIcon } from '../../ui/DockerIcon';
import { Placeholder } from '../Placeholder';
import { loadDetecciones, loadEnergia } from '../../routes-preload';

const Energia = lazy(() => loadEnergia().then((m) => ({ default: m.Energia })));
const DeteccionesPage = lazy(() => loadDetecciones().then((m) => ({ default: m.DeteccionesPage })));

const TABS: { to: string; labelKey: string; icon: string; onvifOnly?: boolean }[] = [
  { to: 'energia', labelKey: 'items.energy', icon: 'bolt' },
  { to: 'luces', labelKey: 'items.lights', icon: 'lightbulb' },
  { to: 'persianas', labelKey: 'items.blinds', icon: 'blinds' },
  { to: 'clima', labelKey: 'items.climate', icon: 'device_thermostat' },
  { to: 'seguridad', labelKey: 'items.security', icon: 'shield' },
  { to: 'detecciones', labelKey: 'items.detections', icon: 'video_library', onvifOnly: true },
];

export function CasaLayout({ user }: { user: PublicUser }) {
  const { t } = useTranslation('nav');
  const { t: tc } = useTranslation('common');
  const { state } = useCasa();
  const hasOnvif =
    !state ||
    Object.values(state.devices).some((d) => d.kind === 'camera' && (d.attrs.source === 'onvif' || d.id.startsWith('onvif:')));

  return (
    <section className="w-full flex flex-col gap-3 flex-1 min-h-0">
      <nav aria-label={t('group.home')} className="page-tabs">
        {TABS.filter((tab) => !tab.onvifOnly || hasOnvif).map((tab) => (
          <NavLink key={tab.to} to={tab.to} className="page-tab">
            <NavIcon icon={tab.icon} className="text-[18px]" />
            {t(tab.labelKey)}
          </NavLink>
        ))}
      </nav>
      <Suspense fallback={null}>
        <Routes>
          <Route index element={<Navigate to="energia" replace />} />
          <Route path="energia" element={<Energia user={user} />} />
          <Route path="luces" element={<PorTipo type="luces" />} />
          <Route path="persianas" element={<PorTipo type="persianas" />} />
          <Route path="clima" element={<PorTipo type="clima" />} />
          <Route path="seguridad" element={<PorTipo type="seguridad" />} />
          <Route path="detecciones" element={<DeteccionesPage />} />
          <Route path="*" element={<Placeholder title={tc('notFound.title')} note={tc('notFound.note')} />} />
        </Routes>
      </Suspense>
    </section>
  );
}
