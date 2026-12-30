import { useTranslation } from 'react-i18next';
import type { ResolvedTheme } from './useTheme';

/** Thumbnail of a theme: sidebar, title, card with switch and button, using the theme's real colors. */
export function ThemePreview({ theme, label }: { theme: ResolvedTheme; label: string }) {
  const { t } = useTranslation('settings-appearance');
  return (
    <div
      role="img"
      aria-label={t('preview', { name: label })}
      data-theme={theme}
      className="dots h-28 rounded-xl overflow-hidden flex gap-2 p-2 border border-border"
      style={{ background: 'var(--bg)', color: 'var(--ink)', fontFamily: 'var(--font-body)' }}
    >
      <div className="flex flex-col items-center gap-1.5 pt-1 w-5">
        <span className="w-4 h-4 rounded-full bg-selected-bg" />
        <span className="w-3 h-3 rounded-full bg-surface-2" />
        <span className="w-3 h-3 rounded-full bg-surface-2" />
      </div>
      <div className="flex-1 flex flex-col gap-1.5 min-w-0">
        <span className="text-[13px] leading-none" style={{ fontFamily: 'var(--font-title)' }}>{t('previewGreeting')}</span>
        <div className="flex-1 bg-surface border border-border p-2 flex flex-col justify-between" style={{ borderRadius: 'calc(var(--radius-card) / 2.5)' }}>
          <div className="flex items-center justify-between">
            <span className="h-1.5 w-10 rounded bg-surface-2" />
            <span className="w-5 h-3 rounded-full bg-toggle flex justify-end p-px"><span className="w-2.5 h-2.5 rounded-full bg-white" /></span>
          </div>
          <div className="flex items-center gap-1">
            <span className="h-3.5 px-2 rounded-full bg-selected-bg text-selected-ink text-[7px] leading-[14px]">{t('previewActive')}</span>
            <span className="w-1.5 h-1.5 rounded-full bg-ok" />
            <span className="w-1.5 h-1.5 rounded-full bg-warn" />
            <span className="w-1.5 h-1.5 rounded-full bg-error" />
          </div>
        </div>
      </div>
    </div>
  );
}
