import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { Device, Kind } from '../../casa/types';
import { deviceIcon, groupDevices, kindLabel, kindName, matchesQuery, stateWord, zoneOf, type FloorGroup } from './catalog';
import { Field } from './ui';
import { useEditorData } from './editor-data';

/** Narrow screens: the picker opens as a bottom sheet (section D of the sketch). */
export function useIsMobile(): boolean {
  const query = '(max-width: 640px)';
  const get = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false);
  const [m, setM] = useState(get);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const on = () => setM(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return m;
}

const iconColor = (d: Device) => (d.kind === 'light' && d.state === 'on' ? 'var(--c-lit)' : undefined);

interface Row { d: Device; g: FloorGroup }

/** Options that go before the devices: "None" (empty id) and others ("Open a link"). */
interface Lead { id: string; label: string; icon: string }

function Options({ groups, rows, hl, setHl, pick, listId, selected, mobile, lead }: { groups: FloorGroup[]; rows: Row[]; hl: number; setHl: (i: number) => void; pick: (id: string) => void; listId: string; selected?: string; mobile: boolean; lead: Lead[] }) {
  const { t } = useTranslation('automations');
  let index = lead.length;
  return (
    <div role="listbox" id={listId} aria-label={t('picker.devices')} className="opts">
      {lead.map((l, i) => (
        <div key={l.id || 'clear'} id={`${listId}-${i}`} role="option" aria-selected={l.id ? selected === l.id : !selected} className={`opt ${hl === i ? 'hl' : ''}`} onMouseMove={() => setHl(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(l.id)}>
          <span aria-hidden className="ms">{l.icon}</span>
          <span><b>{l.label}</b></span>
          <span />
        </div>
      ))}
      {rows.length === 0 && <p className="none">{t('picker.noMatch')}</p>}
      {groups.map((g) => (
        <div key={g.key} role="group" aria-label={mobile || !g.floor ? g.zone : `${g.floor} · ${g.zone}`}>
          <div className="grp" aria-hidden>{mobile || !g.floor ? g.zone : `${g.floor} · ${g.zone}`}</div>
          {g.devices.map((d) => {
            const i = index++;
            const kind = mobile && d.kind === 'sensor' ? kindName('sensor') : kindLabel(d);
            return (
              <div key={d.id} id={`${listId}-${i}`} role="option" aria-selected={d.id === selected} className={`opt ${hl === i ? 'hl' : ''}`} onMouseMove={() => setHl(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(d.id)}>
                <span aria-hidden className="ms" style={{ color: iconColor(d) }}>{deviceIcon(d)}</span>
                <span>
                  <b>{d.name}</b>
                  <small>{kind} · {stateWord(d, d.state)}</small>
                </span>
                {mobile ? <span /> : <code>{d.id}</code>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * Device picker (section B of the sketch): dropdown with search, grouped by "Floor · Room",
 * with icon and type; arrows, Enter and Escape; on mobile, a bottom sheet.
 */
export function DevicePicker({ label, value, onChange, kinds, clearLabel, extras, className = '' }: { label: string; value?: string; onChange: (id: string) => void; kinds: Kind[]; clearLabel?: string; /** Own options after "clearLabel" (its id reaches `onChange`). */ extras?: Lead[]; className?: string }) {
  const { t } = useTranslation('automations');
  const { casa, nameOf } = useEditorData();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hl, setHl] = useState(0);
  const id = useId();
  const listId = `${id}-list`;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const all = useMemo(() => groupDevices(casa, kinds), [casa, kinds]);
  const groups = useMemo(() => all.map((g) => ({ ...g, devices: g.devices.filter((d) => matchesQuery(d, g, q)) })).filter((g) => g.devices.length), [all, q]);
  const rows = useMemo<Row[]>(() => groups.flatMap((g) => g.devices.map((d) => ({ d, g }))), [groups]);
  const lead = useMemo<Lead[]>(() => [...(clearLabel ? [{ id: '', label: clearLabel, icon: 'close' }] : []), ...(extras ?? [])], [clearLabel, extras]);
  const total = rows.length + lead.length;
  const chosenLead = value ? lead.find((l) => l.id === value) : undefined;
  const current = value ? casa?.devices[value] : undefined;

  // When typing, the first result is highlighted (not "Any"): Enter picks what was searched for.
  useEffect(() => setHl(q.trim() && lead.length && rows.length ? lead.length : 0), [q, open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open || mobile) return;
    const out = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', out);
    return () => document.removeEventListener('pointerdown', out);
  }, [open, mobile]);
  useEffect(() => {
    document.getElementById(`${listId}-${hl}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [hl, listId]);

  function close(refocus = true) {
    setOpen(false);
    setQ('');
    if (refocus) setTimeout(() => trigger.current?.focus(), 0);
  }
  function pick(devId: string) {
    onChange(devId);
    close();
  }
  function key(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHl((h) => (total ? (h + 1) % total : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHl((h) => (total ? (h - 1 + total) % total : 0));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHl(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setHl(Math.max(0, total - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (hl < lead.length) return pick(lead[hl].id);
      const row = rows[hl - lead.length];
      if (row) pick(row.d.id);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      close(false);
    }
  }

  const active = `${listId}-${hl}`;
  const room = current ? zoneOf(casa, current) : '';

  return (
    <Field label={label} group labelId={`${id}-l`} className={`picker ${className}`}>
      <div ref={root} className="picker-box">
        {open && !mobile ? (
          <div className="sel dev focus">
            <span aria-hidden className="ms">search</span>
            <span className="txt">
              <input ref={input} role="combobox" aria-label={label} aria-expanded aria-controls={listId} aria-autocomplete="list" aria-activedescendant={total ? active : undefined} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} autoComplete="off" spellCheck={false} />
              <small>{t('picker.typeToSearch')}</small>
            </span>
          </div>
        ) : (
          <button
            ref={trigger}
            type="button"
            role="combobox"
            aria-label={label}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            className="sel dev"
            onClick={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setOpen(true);
              }
            }}
          >
            {chosenLead ? (
              <>
                <span aria-hidden className="ms">{chosenLead.icon}</span>
                <span className="txt">
                  <b>{chosenLead.label}</b>
                </span>
              </>
            ) : current ? (
              <>
                <span aria-hidden className="ms" style={{ color: iconColor(current) }}>{deviceIcon(current)}</span>
                <span className="txt">
                  <b>{current.name}</b>
                  <small>{[room, kindLabel(current)].filter(Boolean).join(' · ')}</small>
                </span>
              </>
            ) : value ? (
              <>
                <span aria-hidden className="ms">help</span>
                <span className="txt">
                  <b>{nameOf(value)}</b>
                  <small>{t('picker.notInHome')}</small>
                </span>
              </>
            ) : (
              <>
                <span aria-hidden className="ms">search</span>
                <span className="txt">
                  <b className="ph">{clearLabel ?? t('picker.choose')}</b>
                  <small>{t('picker.typeToSearch')}</small>
                </span>
              </>
            )}
            <em aria-hidden><span className="ms">expand_more</span></em>
          </button>
        )}
        {open && !mobile && (
          <div className="pop">
            <Options groups={groups} rows={rows} hl={hl} setHl={setHl} pick={pick} listId={listId} selected={value} mobile={false} lead={lead} />
          </div>
        )}
      </div>
      {open && mobile &&
        createPortal(
          <div className="ae-sheet-back" onClick={() => close()}>
            <div role="dialog" aria-modal="true" aria-label={t('picker.choose')} className="ae sheet" onClick={(e) => e.stopPropagation()} onKeyDown={key}>
              <div className="handle" />
              <div className="pop">
                <div className="search">
                  <span aria-hidden className="ms">search</span>
                  <input ref={input} type="search" role="combobox" aria-label={t('picker.search')} aria-expanded aria-controls={listId} aria-autocomplete="list" aria-activedescendant={total ? active : undefined} placeholder={t('picker.typeToSearch')} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" spellCheck={false} />
                </div>
                <Options groups={groups} rows={rows} hl={hl} setHl={setHl} pick={pick} listId={listId} selected={value} mobile lead={lead} />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </Field>
  );
}
