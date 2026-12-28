import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormat } from '../../../i18n/useFormat';

/** 36 px icon button from the sketch. */
export function IconBtn({ icon, label, onClick, disabled, pressed }: { icon: string; label: string; onClick?: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <button type="button" className="iconbtn" aria-label={label} onClick={onClick} disabled={disabled} aria-pressed={pressed}>
      <span aria-hidden className="ms">{icon}</span>
    </button>
  );
}

export interface MenuItem { label: string; icon?: string; onClick: () => void; danger?: boolean; disabled?: boolean; /** Group heading: shown before the first option of each group. */ group?: string; /** Hint under the name. */ hint?: string }

/** "⋯" menu: closes with Escape, on clicking outside or on choosing; arrows move between options. */
export function Menu({ label, items, icon = 'more_vert', align = 'right', text }: { label: string; items: MenuItem[]; icon?: string; align?: 'left' | 'right'; /** With text, the button is a dashed-border "Add…". */ text?: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const out = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', out);
    root.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    return () => document.removeEventListener('pointerdown', out);
  }, [open]);
  function key(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
      root.current?.querySelector<HTMLElement>('button')?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const els = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    els[(i + (e.key === 'ArrowDown' ? 1 : -1) + els.length) % els.length]?.focus();
  }
  return (
    <div className="menu-wrap" ref={root} onKeyDown={key}>
      {text ? (
        <button type="button" className="add" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span aria-hidden className="ms">add</span>
          {text}
        </button>
      ) : (
        <button type="button" className="iconbtn" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span aria-hidden className="ms">{icon}</span>
        </button>
      )}
      {open && (
        <div role="menu" aria-label={label} id={id} className={`menu ${align}`}>
          {items.map((it, i) => (
            <Fragment key={it.label}>
              {it.group && it.group !== items[i - 1]?.group && <div role="presentation" className="menu-group">{it.group}</div>}
              <button
                type="button"
                role="menuitem"
                disabled={it.disabled}
                className={it.danger ? 'danger' : ''}
                onClick={() => {
                  setOpen(false);
                  it.onClick();
                }}
              >
                {it.icon && <span aria-hidden className="ms">{it.icon}</span>}
                {it.hint ? <span className="menu-two">{it.label}<small>{it.hint}</small></span> : it.label}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

/** Field with its label (like the sketch's `.fld`). `group` = label of a chip group, not of a control. */
export function Field({ label, htmlFor, children, className = '', tag, group, labelId }: { label: string; htmlFor?: string; children: ReactNode; className?: string; tag?: string; group?: boolean; labelId?: string }) {
  const text = (
    <>
      {label}
      {tag && <span className="tag">{tag}</span>}
    </>
  );
  return (
    <div className={`fld ${className}`}>
      {group ? <span className="lbl" id={labelId}>{text}</span> : <label className="lbl" htmlFor={htmlFor}>{text}</label>}
      {children}
    </div>
  );
}

/** Native dropdown looking like `.sel` (icon in front and arrow behind). */
export function Select<T extends string>({ label, value, onChange, options, icon, className = '', hint }: { label: string; value: T; onChange: (v: T) => void; options: { value: T; label: string; disabled?: boolean }[]; icon?: string; className?: string; hint?: string }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} className={className}>
      <div className="sel">
        {icon && <span aria-hidden className="ms">{icon}</span>}
        <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)}>
          {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
        </select>
        <em aria-hidden><span className="ms">expand_more</span></em>
      </div>
      {hint && <small className="hint">{hint}</small>}
    </Field>
  );
}

export interface ChipOption { value: string; label: string; /** Accessible name if the chip text is an abbreviation. */ aria?: string }

/** Single-choice (radio buttons) or multiple-choice (toggle buttons) chips. */
export function Chips({ label, options, value, onChange, multi = false, className = '', tag, hint }: { label: string; options: ChipOption[]; value: string | string[]; onChange: (v: string) => void; multi?: boolean; className?: string; tag?: string; hint?: string }) {
  const id = useId();
  const on = (v: string) => (Array.isArray(value) ? value.includes(v) : value === v);
  return (
    <Field label={label} group labelId={id} className={className} tag={tag}>
      <div className="chips" role={multi ? 'group' : 'radiogroup'} aria-labelledby={id}>
        {options.map((o) =>
          multi ? (
            <button key={o.value} type="button" className={`chip ${on(o.value) ? 'on' : ''}`} aria-pressed={on(o.value)} aria-label={o.aria} onClick={() => onChange(o.value)}>
              {o.label}
            </button>
          ) : (
            <button key={o.value} type="button" role="radio" aria-checked={on(o.value)} className={`chip ${on(o.value) ? 'on' : ''}`} onClick={() => onChange(o.value)}>
              {o.label}
            </button>
          ),
        )}
      </div>
      {hint && <small className="hint">{hint}</small>}
    </Field>
  );
}

/** Number with unit inside a `.sel` ("0 min · optional"). While typing, the text belongs to the box (emptying it does not refill it by itself). */
export function NumberBox({ label, value, onChange, min, max, step = 1, suffix, hint, placeholder, tag, className = '' }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; min?: number; max?: number; step?: number; suffix?: string; hint?: string; placeholder?: string; tag?: string; className?: string }) {
  const id = useId();
  const el = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value === undefined ? '' : String(value));
  useEffect(() => {
    if (document.activeElement !== el.current) setText(value === undefined ? '' : String(value));
  }, [value]);
  return (
    <Field label={label} htmlFor={id} tag={tag} className={className}>
      <div className="sel">
        <input
          ref={el}
          id={id}
          type="number"
          inputMode="decimal"
          value={text}
          min={min}
          max={max}
          step={step}
          placeholder={placeholder}
          style={{ width: `${Math.max(text.length, placeholder && !text ? placeholder.length : 1) + 0.6}ch` }}
          onChange={(e) => {
            setText(e.target.value);
            onChange(e.target.value === '' ? undefined : Number(e.target.value));
          }}
          onBlur={() => setText(value === undefined ? '' : String(value))}
        />
        {suffix && <span className="suffix">{suffix}</span>}
        {hint && <em>{hint}</em>}
      </div>
    </Field>
  );
}

/** −  24 °C  +  (temperature with the device's steps). */
export function Stepper({ label, value, onChange, min, max, step, unit, empty = '—' }: { label: string; value: number | undefined; onChange: (v: number) => void; min: number; max: number; step: number; unit: string; empty?: string }) {
  const { t } = useTranslation('automations');
  const fmt = useFormat();
  const id = useId();
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  const text = value === undefined ? empty : `${fmt.number(value, { maximumFractionDigits: 1 })} ${unit}`;
  return (
    <Field label={label} group labelId={id}>
      <div className="sel stepper" role="group" aria-labelledby={id}>
        <button type="button" className="step" aria-label={t('ui.stepper.decrease', { label: label.toLowerCase() })} disabled={value !== undefined && value <= min} onClick={() => onChange(clamp((value ?? min + (max - min) / 2) - step))}>
          <span aria-hidden className="ms">remove</span>
        </button>
        <b aria-live="polite">{text}</b>
        <button type="button" className="step" aria-label={t('ui.stepper.increase', { label: label.toLowerCase() })} disabled={value !== undefined && value >= max} onClick={() => onChange(clamp((value ?? min + (max - min) / 2) + step))}>
          <span aria-hidden className="ms">add</span>
        </button>
      </div>
    </Field>
  );
}

export function TimeBox({ label, value, onChange, className = '' }: { label: string; value: string | undefined; onChange: (v: string) => void; className?: string }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} className={className}>
      <div className="sel">
        <span aria-hidden className="ms">schedule</span>
        <input id={id} type="time" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
      </div>
    </Field>
  );
}

export function TextBox({ label, value, onChange, placeholder, icon, className = '' }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; icon?: string; className?: string }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} className={className}>
      <div className="sel">
        {icon && <span aria-hidden className="ms">{icon}</span>}
        <input id={id} type="text" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      </div>
    </Field>
  );
}

export function CheckBox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="chk">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}
