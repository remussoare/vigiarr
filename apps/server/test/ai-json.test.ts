import { describe, it, expect } from 'vitest';
import { extractJson } from '../src/rules/ai.js';

const rule = '{"name":"Luz","trigger":{"event":"state_changed","to":"*"},"actions":[{"type":"telegram","telegram":{"message":"{{device}} }"}}],"explanation":"ok"}';

describe('extracting the JSON from the model response', () => {
  it('keeps the first complete object even if there is more text or braces afterwards', () => {
    expect(extractJson(`${rule}\n\nNota: también podrías usar {"otra":1}`)).toMatchObject({ name: 'Luz' });
    expect(extractJson(`${rule}\n${rule.replace('Luz', 'Otra')}`)).toMatchObject({ name: 'Luz' });
  });
  it('accepts text before, ```json blocks and <think> reasoning', () => {
    expect(extractJson(`Aquí tienes la regla:\n\`\`\`json\n${rule}\n\`\`\`\nEspero que sirva.`)).toMatchObject({ name: 'Luz' });
    expect(extractJson(`<think>pienso {a}</think>${rule}`)).toMatchObject({ name: 'Luz' });
  });
  it('respects braces inside texts ("{{device}} }")', () => {
    expect((extractJson(rule) as any).actions[0].telegram.message).toBe('{{device}} }');
  });
  it('if a list comes back, takes the first rule', () => {
    expect(extractJson(`[${rule}]`)).toMatchObject({ name: 'Luz' });
  });
  it('without JSON, a clear error', () => {
    expect(() => extractJson('No puedo ayudarte con eso')).toThrow(/did not return a rule/);
  });
});
