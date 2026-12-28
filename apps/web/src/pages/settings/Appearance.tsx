import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicUser, ThemeId } from '@vigiarr/shared';
import { api } from '../../api';
import { Card } from '../../ui/kit';
import { ThemePreview } from '../../theme/ThemePreview';
import i18n, { LANGUAGES, LANGUAGE_NAMES, type Language } from '../../i18n';
import type { SetupStatus } from '../../i18n/LanguageProvider';

/** The texts for each theme are in `settings-appearance:themes.<id>.label|note`. */
const THEME_IDS: ThemeId[] = ['auto', 'nordic', 'soft-ui', 'noche', 'ambar', 'tesla-negro', 'grafito'];

export function ThemePicker({ label, value, onPick }: { label: string; value?: ThemeId; onPick: (t: ThemeId) => void }) {
  const { t } = useTranslation('settings-appearance');
  return (
    <div className="grid gap-2.5 grid-cols-2 md:grid-cols-4" role="radiogroup" aria-label={label}>
      {THEME_IDS.map((id) => {
        const o = { id, label: t(`themes.${id}.label`), note: t(`themes.${id}.note`) };
        return (
        <button key={o.id} type="button" role="radio" aria-label={o.label} aria-checked={value === o.id} onClick={() => onPick(o.id)}
          className={`text-left rounded-2xl p-2 pb-3 border-2 flex flex-col gap-2 ${value === o.id ? 'border-[var(--selected-bg)] bg-surface' : 'border-transparent bg-surface-2'}`}>
          {o.id === 'auto' ? (
            <div className="grid grid-cols-2 gap-1">
              <ThemePreview theme="nordic" label={t('autoDay')} />
              <ThemePreview theme="noche" label={t('autoNight')} />
            </div>
          ) : (
            <ThemePreview theme={o.id} label={o.label} />
          )}
          <div className="px-1">
            <div className="font-semibold">{o.label}{value === o.id && ' ✓'}</div>
            <div className="text-xs text-muted">{o.note}</div>
          </div>
        </button>
        );
      })}
    </div>
  );
}

type Defaults = { language: Language; defaultTheme: ThemeId; defaultMenu: 'abierto' | 'plegado'; defaultContainersView: 'baldosas' | 'tarjetas' | 'filas' };

function DefaultRow({ icon, title, sub, children }: { icon: string; title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="s-row">
      <span aria-hidden className="ms s-ico">{icon}</span>
      <div className="min-w-0 flex-1"><b className="text-[13.5px]">{title}</b><div className="c-sub !text-[11px]">{sub}</div></div>
      {children}
    </div>
  );
}

export function Appearance({ me }: { me: PublicUser }) {
  const { t } = useTranslation('settings-appearance');
  const qc = useQueryClient();
  const self = useQuery({ queryKey: ['me'], queryFn: () => api<PublicUser>('/me'), initialData: me });
  const s = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<Defaults>('/admin/settings') });
  const mine = useMutation({
    mutationFn: (theme: ThemeId) => api<PublicUser>(`/admin/users/${me.id}`, { method: 'PATCH', json: { theme } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['admin', 'users'] });
    },
  });
  const def = useMutation({
    mutationFn: (patch: Partial<Defaults>) => api('/admin/settings', { method: 'PUT', json: patch }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
      qc.invalidateQueries({ queryKey: ['ui-defaults'] });
    },
  });
  const lang = useMutation({
    mutationFn: (language: Language) => api('/admin/settings', { method: 'PUT', json: { language } }),
    onSuccess: (_r, language) => {
      // Instantly and across the whole web app: changes i18next and the public cache read by LanguageProvider (no reload).
      qc.setQueryData<SetupStatus>(['setup'], (old) => (old ? { ...old, language } : old));
      void i18n.changeLanguage(language);
      qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
    },
  });
  const sel = 's-dd !pr-2 appearance-none cursor-pointer';
  return (
    <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr] items-start">
      <Card className="!p-4">
        <div className="flex items-center gap-2 mb-3"><b className="text-[15px]">{t('myTheme.title')}</b><span className="c-sub">{t('myTheme.note')}</span></div>
        <ThemePicker label={t('myTheme.title')} value={self.data?.theme} onPick={(theme) => mine.mutate(theme)} />
      </Card>
      <div className="flex flex-col gap-4">
        <Card className="!p-4 flex flex-col gap-1.5">
          <DefaultRow icon="translate" title={t('language.title')} sub={t('language.sub')}>
            <select aria-label={t('language.aria')} className={sel} value={s.data?.language ?? i18n.language} onChange={(e) => lang.mutate(e.target.value as Language)}>
              {LANGUAGES.map((l) => <option key={l} value={l} lang={l}>{LANGUAGE_NAMES[l]}</option>)}
            </select>
          </DefaultRow>
        </Card>
      <Card className="!p-4 flex flex-col gap-1.5">
        <b className="text-[15px] mb-1.5">{t('defaults.title')}</b>
        <DefaultRow icon="palette" title={t('defaults.theme.title')} sub={t('defaults.theme.sub')}>
          <select aria-label={t('defaults.theme.aria')} className={sel} value={s.data?.defaultTheme ?? 'auto'} onChange={(e) => def.mutate({ defaultTheme: e.target.value as ThemeId })}>
            {THEME_IDS.map((id) => <option key={id} value={id}>{t(`themes.${id}.label`)}</option>)}
          </select>
        </DefaultRow>
        <DefaultRow icon="left_panel_open" title={t('defaults.menu.title')} sub={t('defaults.menu.sub')}>
          <select aria-label={t('defaults.menu.aria')} className={sel} value={s.data?.defaultMenu ?? 'abierto'} onChange={(e) => def.mutate({ defaultMenu: e.target.value as Defaults['defaultMenu'] })}>
            <option value="abierto">{t('defaults.menu.open')}</option>
            <option value="plegado">{t('defaults.menu.closed')}</option>
          </select>
        </DefaultRow>
        <DefaultRow icon="table_rows" title={t('defaults.containers.title')} sub={t('defaults.containers.sub')}>
          <select aria-label={t('defaults.containers.aria')} className={sel} value={s.data?.defaultContainersView ?? 'filas'} onChange={(e) => def.mutate({ defaultContainersView: e.target.value as Defaults['defaultContainersView'] })}>
            <option value="filas">{t('defaults.containers.rows')}</option>
            <option value="tarjetas">{t('defaults.containers.cards')}</option>
            <option value="baldosas">{t('defaults.containers.tiles')}</option>
          </select>
        </DefaultRow>
      </Card>
      </div>
    </div>
  );
}
