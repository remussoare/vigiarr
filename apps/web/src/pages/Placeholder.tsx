import { useTranslation } from 'react-i18next';

export function Placeholder({ title, note }: { title: string; note?: string }) {
  const { t } = useTranslation('ui');
  return (
    <section className="max-w-5xl">
      <h1 className="font-title text-2xl font-bold tracking-tight mb-2">{title}</h1>
      <p className="text-muted">{note ?? t('placeholder.note')}</p>
    </section>
  );
}
