import { useTranslation } from 'react-i18next';
import type { Device } from '../types';

/** Scene: name and "Activate" button. */
export function SceneRow({ d, label, onActivate }: { d: Device; label?: string; onActivate: () => void }) {
  const { t } = useTranslation('casa');
  const name = label ?? d.name;
  return (
    <li>
      <span className="li">
        <span className="ms" aria-hidden="true">movie</span>
        <b>{name}</b>
        <small>{t('scene.label')}</small>
      </span>
      <button type="button" className="btn sm" aria-label={t('scene.activateAria', { name })} onClick={onActivate}>{t('scene.activate')}</button>
    </li>
  );
}
