import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CasaScope } from './CasaScope';
import { useCasa } from './useCasa';
import { useCameras } from './CameraGrid';
import { CameraEventsHistory } from './CameraEventsHistory';

/** Dedicated full-screen page for local ONVIF camera detection history (/casa/detecciones). */
export function DeteccionesPage() {
  const { t } = useTranslation('casa');
  const { state, loading } = useCasa();
  const cams = useCameras(state ?? { status: 'unset', floors: [], devices: {}, people: [], weather: null, quick: [] }, 'todas');

  return (
    <CasaScope>
      <header className="hd">
        <div>
          <h1>{t('cameras.history.title')}</h1>
        </div>
        <div className="acts" style={{ marginLeft: 'auto' }}>
          <Link to="/casa/seguridad" className="btn">
            <span className="ms" aria-hidden="true">shield</span>
            {t('types.seguridad')}
          </Link>
        </div>
      </header>
      {loading && !state && <p className="zlabel" role="status">{t('loading')}</p>}
      {state && state.status === 'unset' && (
        <div className="empty" role="status">
          <h2>{t('empty.title')}</h2>
          <p>{t('byType.connectToSee', { what: t('cameras.history.title').toLowerCase() })}</p>
          <Link className="btn" to="/">{t('byType.goHome')}</Link>
        </div>
      )}
      {state && state.status !== 'unset' && (
        <CameraEventsHistory cameras={cams} standalone />
      )}
    </CasaScope>
  );
}
