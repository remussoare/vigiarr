import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ACTIVITY_CATEGORIES, type ActivityCategory } from '@vigiarr/shared';
import { api } from '../../api';
import { Card } from '../../ui/kit';

const DEFAULT: ActivityCategory[] = ['casa', 'multimedia'];

/** Which Activity categories the family sees; saved automatically when ticked. The administrator sees everything. */
export function ActivityFamily() {
  const { t } = useTranslation('settings-users');
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<{ activityFamily?: ActivityCategory[] }>('/admin/settings') });
  const save = useMutation({
    mutationFn: (activityFamily: ActivityCategory[]) => api('/admin/settings', { method: 'PUT', json: { activityFamily } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
      void qc.invalidateQueries({ queryKey: ['server', 'activity'] });
    },
  });
  const current = settings.data?.activityFamily ?? DEFAULT;
  const toggle = (c: ActivityCategory) => save.mutate(ACTIVITY_CATEGORIES.filter((x) => (x === c ? !current.includes(c) : current.includes(x))));
  return (
    <Card className="!p-4">
      <b className="text-[15px] block mb-1">{t('activityFamily.title')}</b>
      <p className="c-sub mb-2">{t('activityFamily.hint')}</p>
      <div className="flex flex-col">
        {ACTIVITY_CATEGORIES.map((c) => (
          <label key={c} className="flex items-center gap-3 py-2 cursor-pointer">
            <input type="checkbox" className="w-4 h-4 accent-[var(--accent)]" checked={current.includes(c)} disabled={!settings.data} onChange={() => toggle(c)} />
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-semibold">{t(`activityFamily.categories.${c}.name`)}</span>
              <span className="block text-xs text-muted">{t(`activityFamily.categories.${c}.note`)}</span>
            </span>
          </label>
        ))}
      </div>
    </Card>
  );
}
