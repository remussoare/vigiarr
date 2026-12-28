import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { MotionConfig } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type AutomationRule, type RuleAction, type RuleCondition, type RuleTrigger, ruleToYaml, yamlToRule, type YamlRuleError } from '@vigiarr/shared';
import { api, ApiError } from '../../../api';
import i18n from '../../../i18n';
import { useConfirm } from '../../../ui/kit';
import './editor.css';
import { ActionBody } from './ActionCard';
import { Card } from './Card';
import { ConditionBody } from './ConditionCard';
import { EditorDataProvider, useEditorDataLoader } from './editor-data';
import { OFFERED_ACTIONS, actionInfo, actionKey, actionLabel, CONDITION_TYPES, categoryOf, conditionInfo, conditionLabel, newAction, offeredTriggers, ruleVars, TRIGGER_TYPES, triggerGroupLabel, triggerHint, triggerInfo, triggerLabel, type ActionKey, type TriggerKey } from './model';
import { describeAction, describeRule } from './rule-text';
import { TriggerBody } from './TriggerCard';
import { IconBtn, Menu, type MenuItem } from './ui';

type Which = 't' | 'c' | 'a';
interface Draft {
  rule: AutomationRule;
  keys: Record<Which, string[]>;
  open: string[];
}

let counter = 0;
const uid = () => `k${++counter}`;
const keysFor = (r: AutomationRule): Record<Which, string[]> => ({ t: r.triggers.map(uid), c: r.conditions.map(uid), a: r.actions.map(uid) });

export const blankRule = (): AutomationRule => ({
  id: `rule-${Date.now()}`,
  name: i18n.t('automations:editor.newName'),
  description: '',
  category: 'casa',
  enabled: true,
  // No wait by default: whoever wants to avoid repeats picks it in the message.
  cooldownMinutes: 0,
  triggers: [TRIGGER_TYPES[0].make()],
  conditions: [],
  actions: [],
  triggerCount: 0,
  createdAt: 0,
  updatedAt: 0,
});

const LIST = { t: 'triggers', c: 'conditions', a: 'actions' } as const;

/** A reason (translated): what the server says, or an explanation of its codes. */
function reason(e: unknown): string {
  const m = e instanceof ApiError ? e.message : e instanceof Error ? e.message : '';
  if (m === 'invalid_rule' || m === 'invalid_rule_or_yaml') return i18n.t('automations:editor.reason.invalidRule');
  if (m === 'network_error') return i18n.t('automations:editor.reason.network');
  if (m === 'forbidden') return i18n.t('automations:editor.reason.forbidden');
  if (/^[a-z_]+$/.test(m)) return i18n.t('automations:editor.reason.code', { code: m });
  return m || i18n.t('automations:editor.reason.generic');
}

function Block({ id, icon, title, hint, children }: { id: string; icon: string; title: string; hint: string; children: ReactNode }) {
  return (
    <section className="block" aria-labelledby={id}>
      <h3 id={id}>
        <span aria-hidden className="ms">{icon}</span>
        {title}
        <small>· {hint}</small>
      </h3>
      {children}
    </section>
  );
}

function Editor({ initial, isNew, listPath }: { initial: AutomationRule; isNew: boolean; listPath: string }) {
  const { t, i18n: inst } = useTranslation('automations');
  /** Text of the error that yamlToRule returns as code + params. */
  const yamlText = (e?: YamlRuleError): string => {
    if (!e) return t('editor.yamlInvalid');
    if (e.code === 'not_object') return t('editor.yamlError.notObject');
    if (e.code === 'invalid_field') return t('editor.yamlError.invalidField', { path: e.params.path || t('editor.yamlError.rule'), message: e.params.message });
    return t('editor.yamlError.syntax', { message: e.params.message || t('editor.yamlError.syntaxHint') });
  };
  const nav = useNavigate();
  const qc = useQueryClient();
  const data = useEditorDataLoader();
  const { ask, dlg } = useConfirm();
  const first = useRef<Draft | null>(null);
  if (!first.current) {
    const keys = keysFor(initial);
    first.current = { rule: initial, keys, open: isNew && initial.triggers.length === 1 && !initial.triggers[0].entityId && initial.actions.length === 0 ? [keys.t[0]] : [] };
  }
  const [d, setD] = useState<Draft>(first.current);
  const [snapshot] = useState(() => JSON.stringify(initial));
  const [yamlMode, setYamlMode] = useState(false);
  const [yaml, setYaml] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { rule } = d;

  const patch = (p: Partial<AutomationRule>) => setD((s) => ({ ...s, rule: { ...s.rule, ...p } }));
  const toggle = (k: string) => setD((s) => ({ ...s, open: s.open.includes(k) ? s.open.filter((x) => x !== k) : [...s.open, k] }));

  /** Operations on a list (triggers, conditions or actions) that keep their keys. */
  function edit<T>(w: Which, fn: (items: T[], keys: string[]) => { items: T[]; keys: string[]; open?: string }, recategorize = false) {
    setD((s) => {
      const r = fn(s.rule[LIST[w]] as T[], s.keys[w]);
      const next = { ...s.rule, [LIST[w]]: r.items } as AutomationRule;
      if (recategorize) next.category = categoryOf(next.triggers);
      return { rule: next, keys: { ...s.keys, [w]: r.keys }, open: r.open ? [...s.open, r.open] : s.open };
    });
  }
  const setItem = <T,>(w: Which, i: number, v: T, recategorize = false) => edit<T>(w, (items, keys) => ({ items: items.map((x, j) => (j === i ? v : x)), keys }), recategorize);
  const addItem = <T,>(w: Which, v: T) => edit<T>(w, (items, keys) => { const k = uid(); return { items: [...items, v], keys: [...keys, k], open: k }; }, w === 't');
  const removeItem = <T,>(w: Which, i: number) => edit<T>(w, (items, keys) => ({ items: items.filter((_, j) => j !== i), keys: keys.filter((_, j) => j !== i) }), w === 't');
  const dupItem = <T,>(w: Which, i: number) => edit<T>(w, (items, keys) => { const k = uid(); return { items: [...items.slice(0, i + 1), structuredClone(items[i]), ...items.slice(i + 1)], keys: [...keys.slice(0, i + 1), k, ...keys.slice(i + 1)], open: k }; }, w === 't');
  const moveItem = <T,>(w: Which, i: number, by: number) =>
    edit<T>(w, (items, keys) => {
      const j = i + by;
      if (j < 0 || j >= items.length) return { items, keys };
      const a = [...items];
      const k = [...keys];
      [a[i], a[j]] = [a[j], a[i]];
      [k[i], k[j]] = [k[j], k[i]];
      return { items: a, keys: k };
    });

  const fallenOk = rule.triggers.some((t) => t.event === 'container_down');
  const vars = useMemo(() => ruleVars(rule.triggers), [rule.triggers, inst.language]); // eslint-disable-line react-hooks/exhaustive-deps
  const [results, setResults] = useState<{ label: string; ok: boolean; detail: string }[] | null>(null);
  // "Test": runs the actions now with sample data (if any of them moves things, it asks first).
  const test = useMutation({
    mutationFn: (r: AutomationRule) => api<{ results: { label: string; ok: boolean; detail: string }[] }>('/admin/rules/test', { method: 'POST', json: { rule: { ...r, yaml: undefined } } }),
    onSuccess: (r) => setResults(r.results),
    onError: (e) => setError(reason(e)),
  });
  function runTest() {
    setError(null);
    setResults(null);
    let r = rule;
    if (yamlMode) {
      const y = yamlToRule(yaml, { fallbackName: t('editor.newName') });
      if (!y.valid || !y.rule) return setError(yamlText(y.error));
      r = { ...y.rule, id: rule.id };
    }
    if (!r.actions.length) return setError(t('editor.noActionToTest'));
    const moves = r.actions.filter((a) => a.type === 'casa_action' || a.type.startsWith('docker_') || a.type === 'media_pause_torrents' || a.type === 'media_resume_torrents' || a.type === 'cleanup_run');
    if (moves.length) {
      ask({ title: t('editor.testConfirm.title'), message: t('editor.testConfirm.message', { actions: moves.map((a) => describeAction(a, data.nameOf, 'title')).join(', ') }), confirmLabel: t('editor.testConfirm.confirm'), run: () => test.mutate(r) });
    } else test.mutate(r);
  }
  const dirty = JSON.stringify(rule) !== snapshot || yamlMode;
  const sentence = useMemo(() => `${describeRule(rule, data.names, data.devices)}.`, [rule, data.names, data.devices, inst.language]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: (r: AutomationRule) => api<AutomationRule>('/admin/rules', { method: 'POST', json: { rule: { ...r, yaml: undefined } } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['admin', 'rules'] });
      nav(listPath, { state: { toast: t(r.enabled ? 'editor.saved' : 'editor.savedPaused', { name: r.name }) } });
    },
    onError: (e) => setError(reason(e)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/admin/rules/${rule.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'rules'] });
      nav(listPath, { state: { toast: t('editor.deleted') } });
    },
    onError: (e) => setError(reason(e)),
  });

  function leave() {
    if (!dirty) return nav(listPath);
    ask({ title: t('editor.discard.title'), message: t('editor.discard.message'), confirmLabel: t('editor.discard.confirm'), danger: true, run: () => nav(listPath) });
  }
  function submit() {
    setError(null);
    if (yamlMode) {
      const r = yamlToRule(yaml, { fallbackName: t('editor.newName') });
      if (!r.valid || !r.rule) return setError(yamlText(r.error));
      return save.mutate({ ...r.rule, id: rule.id });
    }
    save.mutate(rule);
  }
  function toYaml() {
    setYaml(ruleToYaml(rule));
    setError(null);
    setYamlMode(true);
  }
  function fromYaml() {
    const r = yamlToRule(yaml, { fallbackName: t('editor.newName') });
    if (!r.valid || !r.rule) return setError(yamlText(r.error));
    setError(null);
    setD({ rule: { ...r.rule, id: rule.id }, keys: keysFor(r.rule), open: [] });
    setYamlMode(false);
  }
  function duplicate() {
    const copy: AutomationRule = { ...structuredClone(rule), id: `rule-${Date.now()}`, name: t('editor.copyName', { name: rule.name }), triggerCount: 0, lastTriggeredAt: undefined, createdAt: 0, updatedAt: 0, yaml: undefined };
    nav(`${listPath}/nueva`, { state: { rule: copy } });
  }

  const menu: MenuItem[] = [
    yamlMode ? { label: t('editor.menu.backToEditor'), icon: 'edit_note', onClick: fromYaml } : { label: t('editor.menu.editYaml'), icon: 'code', onClick: toYaml },
    { label: t('editor.menu.duplicate'), icon: 'content_copy', onClick: duplicate },
    ...(isNew ? [] : [{ label: t('editor.menu.delete'), icon: 'delete', danger: true, onClick: () => ask({ title: t('editor.delete.title'), message: t('editor.delete.message', { name: rule.name }), confirmLabel: t('editor.delete.confirm'), danger: true, run: () => remove.mutate() }) }]),
  ];
  const cardMenu = (w: Which, i: number, len: number, extra?: MenuItem[]): MenuItem[] => [
    { label: t('editor.menu.duplicate'), icon: 'content_copy', onClick: () => dupItem(w, i) },
    ...(extra ?? []),
    { label: t('editor.menu.delete'), icon: 'delete', danger: true, onClick: () => removeItem(w, i) },
  ].filter(Boolean) as MenuItem[];
  const orderMenu = (i: number, len: number): MenuItem[] => [
    { label: t('editor.menu.up'), icon: 'arrow_upward', disabled: i === 0, onClick: () => moveItem('a', i, -1) },
    { label: t('editor.menu.down'), icon: 'arrow_downward', disabled: i === len - 1, onClick: () => moveItem('a', i, 1) },
  ];

  return (
    <EditorDataProvider value={data}>
      <MotionConfig reducedMotion="user">
        <div className="ae">
          {dlg}
          <div className="top">
            <button type="button" className="back" aria-label={t('editor.backToList')} onClick={leave}>
              <span aria-hidden className="ms">arrow_back</span>
            </button>
            {yamlMode ? (
              <div className="title">
                <span className="yaml-name">{rule.name}</span>
                <small>{t('editor.yamlNote')}</small>
              </div>
            ) : (
              <div className="title">
                <input aria-label={t('editor.name')} value={rule.name} onChange={(e) => patch({ name: e.target.value })} placeholder={t('editor.namePlaceholder')} />
                <input className="desc" aria-label={t('editor.description')} value={rule.description} onChange={(e) => patch({ description: e.target.value })} placeholder={t('editor.descriptionPlaceholder')} />
              </div>
            )}
            {!yamlMode && (
              <button type="button" role="switch" aria-checked={rule.enabled} aria-label={t('editor.active')} className={`sw ${rule.enabled ? 'on' : ''}`} onClick={() => patch({ enabled: !rule.enabled })} />
            )}
            <Menu label={t('editor.moreActions')} items={menu} />
          </div>

          {yamlMode ? (
            <textarea aria-label="YAML" className="yaml" value={yaml} onChange={(e) => setYaml(e.target.value)} spellCheck={false} />
          ) : (
            <>
              <Block id="ae-when" icon="bolt" title={t('editor.when.title')} hint={t('editor.when.hint')}>
                {rule.triggers.map((t, i) => (
                  <Card
                    key={d.keys.t[i]}
                    kind="trigger"
                    info={triggerInfo(t, data)}
                    open={d.open.includes(d.keys.t[i])}
                    onToggle={() => toggle(d.keys.t[i])}
                    menu={cardMenu('t', i, rule.triggers.length)}
                  >
                    <TriggerBody
                      trigger={t}
                      onChange={(v: RuleTrigger) => setItem('t', i, v)}
                      onType={(k: TriggerKey) => setItem('t', i, TRIGGER_TYPES.find((x) => x.key === k)!.make(), true)}
                    />
                  </Card>
                ))}
                <Menu label={t('editor.when.add')} text={t('editor.when.add')} align="left" items={offeredTriggers(data.cleanuparr).map((x) => ({ label: triggerLabel(x.key), icon: x.icon, group: x.group && triggerGroupLabel(x.group), hint: x.hint ? triggerHint(x.key) : undefined, onClick: () => addItem('t', x.make()) }))} />
              </Block>

              <Block id="ae-if" icon="filter_alt" title={t('editor.if.title')} hint={t('editor.if.hint')}>
                {rule.conditions.map((c, i) => (
                  <Card key={d.keys.c[i]} kind="condition" info={conditionInfo(c, data)} open={d.open.includes(d.keys.c[i])} onToggle={() => toggle(d.keys.c[i])} menu={cardMenu('c', i, rule.conditions.length)}>
                    <ConditionBody condition={c} onChange={(v: RuleCondition) => setItem('c', i, v)} />
                  </Card>
                ))}
                <Menu label={t('editor.if.add')} text={t('editor.if.add')} align="left" items={CONDITION_TYPES.map((x) => ({ label: conditionLabel(x.key), icon: x.icon, onClick: () => addItem('c', x.make()) }))} />
              </Block>

              <Block id="ae-then" icon="play_arrow" title={t('editor.then.title')} hint={t('editor.then.hint')}>
                {rule.actions.map((a, i) => (
                  <Card key={d.keys.a[i]} kind="action" info={actionInfo(a, data)} open={d.open.includes(d.keys.a[i])} onToggle={() => toggle(d.keys.a[i])} menu={cardMenu('a', i, rule.actions.length, orderMenu(i, rule.actions.length))}>
                    <ActionBody action={a} onChange={(v: RuleAction) => setItem('a', i, v)} cooldown={rule.cooldownMinutes} onCooldown={(n) => patch({ cooldownMinutes: n })} fallenOk={fallenOk} vars={vars} hasMedia={rule.triggers.some((t) => t.domain === 'media')} />
                  </Card>
                ))}
                <Menu label={t('editor.then.add')} text={t('editor.then.add')} align="left" items={OFFERED_ACTIONS.map((x) => ({ label: actionLabel(x.key), icon: x.icon, onClick: () => addItem('a', newAction(x.key as ActionKey, fallenOk)) }))} />
              </Block>
            </>
          )}

          {error && (
            <div role="alert" className="err">
              <span aria-hidden className="ms">error</span>
              <div>{error}</div>
            </div>
          )}

          {results && (
            <section className="test-results" aria-label={t('editor.testResults')}>
              <h4>{t('editor.testResults')}</h4>
              <ul>
                {results.map((x, i) => (
                  <li key={i}>
                    <span aria-hidden className="ms" style={{ color: x.ok ? 'var(--ok)' : 'var(--error)' }}>{x.ok ? 'check_circle' : 'error'}</span>
                    <span><b>{x.label}</b> · {x.detail}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="foot">
            <span className="sum">{yamlMode ? '' : sentence}</span>
            <button type="button" className="btn ghost" onClick={leave}>{t('editor.cancel')}</button>
            <button type="button" className="btn" onClick={runTest} disabled={test.isPending} title={t('editor.testTitle')}>
              <span aria-hidden className="ms">science</span>
              {test.isPending ? t('editor.testing') : t('editor.test')}
            </button>
            <button type="button" className="btn pri" onClick={submit} disabled={save.isPending}>
              <span aria-hidden className="ms">check</span>
              {save.isPending ? t('editor.saving') : t('editor.save')}
            </button>
          </div>
        </div>
      </MotionConfig>
    </EditorDataProvider>
  );
}

/** Editor page: /ajustes/automatizaciones/nueva and /ajustes/automatizaciones/:id. */
export function RuleEditorPage() {
  const { id } = useParams();
  const loc = useLocation();
  const listPath = '/ajustes/automatizaciones';
  const state = loc.state as { rule?: AutomationRule } | null;
  const isNew = !id || id === 'nueva';
  const rules = useQuery({ queryKey: ['admin', 'rules'], queryFn: () => api<AutomationRule[]>('/admin/rules'), enabled: !isNew });
  const nav = useNavigate();
  const { t } = useTranslation('automations');

  if (isNew) {
    // Templates, the AI and "Duplicate" bring the rule in the navigation state.
    return <Editor key={loc.key} initial={state?.rule ?? blankRule()} isNew listPath={listPath} />;
  }
  if (rules.isLoading) return <p className="ae-msg">{t('editor.loading')}</p>;
  const found = rules.data?.find((r) => r.id === id);
  if (!found) {
    return (
      <div className="ae-msg">
        <p>{t('editor.notFound')}</p>
        <button type="button" className="btn" onClick={() => nav(listPath)}>{t('editor.backToList')}</button>
      </div>
    );
  }
  return <Editor key={found.id} initial={found} isNew={false} listPath={listPath} />;
}
