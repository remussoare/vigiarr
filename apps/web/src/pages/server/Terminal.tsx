import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

const CLOSE_REASON: Record<number, string> = { 4404: 'notRunning', 4401: 'sessionClosed', 1011: 'dockerCut' };

/** Terminal inside the container (docker exec with bash or sh). Admin only and from home: enforced by the server. */
export default function Terminal({ name }: { name: string }) {
  const { t } = useTranslation('containers');
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'connecting' | 'connected' | 'closed'>('connecting');
  const [reason, setReason] = useState('');
  const [session, setSession] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setState('connecting');
    setReason('');
    const term = new XTerm({ cursorBlink: true, fontFamily: 'JetBrains Mono, ui-monospace, monospace', fontSize: 13, theme: { background: '#11141c', foreground: '#d7f7d7' } });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/api/ws/exec/${encodeURIComponent(name)}`);
    const send = (m: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
    const resize = () => {
      fit.fit();
      send({ type: 'resize', cols: term.cols, rows: term.rows });
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === 'ready') {
        setState('connected');
        resize();
        term.focus();
      } else if (m.type === 'output') term.write(m.data);
    };
    ws.onclose = (e) => {
      setState('closed');
      setReason(i18n.t(`containers:terminal.close.${CLOSE_REASON[e.code] ?? (e.code === 1006 ? 'cannotOpen' : 'closed')}`));
    };
    const input = term.onData((data) => send({ type: 'input', data }));
    const ro = new ResizeObserver(() => resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      input.dispose();
      ws.close();
      term.dispose();
    };
  }, [name, session]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3 text-sm">
        <span className="mono-label flex-1">{t('terminal.title', { state: t(`terminal.state.${state}`) })}</span>
        {state === 'closed' && (
          <button type="button" className="h-8 px-3 rounded-lg bg-selected-bg text-selected-ink text-sm" onClick={() => setSession((n) => n + 1)}>
            {t('terminal.reconnect')}
          </button>
        )}
      </div>
      {reason && <p className="text-sm text-muted">{reason}</p>}
      <div ref={box} className="h-[60vh] min-h-[300px] rounded-2xl overflow-hidden p-2" style={{ background: '#11141c' }} />
      <p className="text-xs text-muted">{t('terminal.note')}</p>
    </div>
  );
}
