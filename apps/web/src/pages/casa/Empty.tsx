import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

/** Empty state when Home Assistant is not connected: the admin connects it; family members ask for it. */
export function EmptyCasa({ admin }: { admin: boolean }) {
  const { t } = useTranslation('casa');
  return (
    <div className="empty" role="status">
      <span className="ms" aria-hidden="true" style={{ fontSize: 32 }}>home</span>
      <h2>{t('empty.title')}</h2>
      {admin ? (
        <>
          <p>{t('empty.adminNote')}</p>
          <Link className="btn" to="/ajustes/conexiones">{t('empty.connect')}</Link>
        </>
      ) : (
        <p>{t('empty.askAdmin')}</p>
      )}
    </div>
  );
}
