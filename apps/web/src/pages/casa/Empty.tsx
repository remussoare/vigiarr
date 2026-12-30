import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

/** Empty state when Home Assistant is not connected: the admin connects it; family members ask for it. */
export function EmptyCasa({ admin, onDismiss }: { admin: boolean; onDismiss?: () => void }) {
  const { t } = useTranslation('casa');
  return (
    <div className="empty" role="status">
      {onDismiss && (
        <button
          type="button"
          className="ib sm empty-dismiss"
          aria-label={t('empty.dismiss')}
          title={t('empty.dismiss')}
          onClick={onDismiss}
        >
          <span className="ms" aria-hidden="true">close</span>
        </button>
      )}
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
