import type { ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import './casa.css';
import { useToasts } from './store';

/** Wrapper for the Home pages: applies the sketch's styles and shows brief notices. */
export function CasaScope({ children, className = '' }: { children: ReactNode; className?: string }) {
  const toasts = useToasts();
  return (
    <div className={`casa casa-page ${className}`}>
      {/* If the system asks for less motion, motion respects it. */}
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}
      </div>
    </div>
  );
}
