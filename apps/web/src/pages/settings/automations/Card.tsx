import { useId, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { Menu, type MenuItem } from './ui';
import type { CardInfo } from './model';

/** Collapsible card (sketch): closed it reads as a sentence with icon and subtitle; open it shows its fields. */
export function Card({ info, open, onToggle, menu, children, kind }: { info: CardInfo; open: boolean; onToggle: () => void; menu: MenuItem[]; children: ReactNode; kind: 'trigger' | 'condition' | 'action' }) {
  const { t } = useTranslation('automations');
  const body = useId();
  return (
    <div className={`card ${open ? 'open' : ''}`} data-kind={kind}>
      <div className="ch">
        <button type="button" className="ch-main" aria-expanded={open} aria-controls={body} onClick={onToggle}>
          <span className={`ci ${info.tone ?? ''}`}>
            <span aria-hidden className="ms">{info.icon}</span>
          </span>
          <span className="ct">
            <b>{info.title}</b>
            <span>{info.subtitle}</span>
          </span>
          <span className="iconbtn" aria-hidden>
            <span className="ms">{open ? 'expand_less' : 'expand_more'}</span>
          </span>
        </button>
        <Menu label={t('card.moreActions', { kind: t(`card.kind.${kind}`), title: info.title })} items={menu} />
      </div>
      {open && (
        <motion.div id={body} className="cb" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}>
          {children}
        </motion.div>
      )}
    </div>
  );
}
