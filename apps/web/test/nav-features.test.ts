import { describe, it, expect } from 'vitest';
import { visibleItems } from '../src/layout/nav';

const ids = (f?: Parameters<typeof visibleItems>[2], where: 'rail' | 'mobile' = 'rail') => visibleItems(true, where, f).map((i) => i.id);
const none = { docker: false, servidor: false, casa: false, multimedia: false };

describe('menu according to what is connected', () => {
  it('with no connection data (loading or with error) everything is shown', () => {
    expect(ids(undefined)).toEqual(expect.arrayContaining(['docker', 'servidor', 'multimedia', 'luces', 'energia']));
  });
  it('without Docker, Docker is hidden and the rest stays', () => {
    const r = ids({ ...none, docker: true, servidor: true, casa: true, multimedia: true } as never).filter((x) => x !== 'docker');
    expect(ids({ docker: false, servidor: true, casa: true, multimedia: true })).toEqual(r);
  });
  it('with nothing connected, Home, Alerts and Settings remain', () => {
    expect(ids(none)).toEqual(['inicio', 'avisos', 'ajustes']);
  });
  it('without Home Assistant the whole Home disappears and mobile promotes Docker and Server', () => {
    const all = { docker: true, servidor: true, casa: false, multimedia: true };
    expect(ids(all)).not.toEqual(expect.arrayContaining(['luces']));
    expect(ids(all, 'mobile')).toEqual(['inicio', 'multimedia', 'docker', 'servidor', 'mas']);
    expect(ids({ docker: false, servidor: true, casa: false, multimedia: false }, 'mobile')).toEqual(['inicio', 'servidor', 'mas']);
  });
});
