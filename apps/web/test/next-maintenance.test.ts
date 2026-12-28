import { nextRuns } from '../src/pages/server/nextMaintenance';

const S = { smartShort: 'daily', smartLong: 'weekly', raidCheck: 'off', hour: 3, weekday: 0 } as const;
describe('next maintenance', () => {
  it('short test today if it is not yet 3; otherwise, tomorrow', () => {
    expect(nextRuns(S, new Date(2026, 9, 12, 1, 0)).short).toBe('today 3:00'); // Monday 12-Oct-2026
    expect(nextRuns(S, new Date(2026, 9, 12, 10, 0)).short).toBe('tomorrow 3:00');
  });
  it('weekly long test: the next Sunday', () => {
    expect(nextRuns(S, new Date(2026, 9, 12, 10, 0)).long).toBe('Sunday 3:00');
    expect(nextRuns(S, new Date(2026, 9, 18, 1, 0)).long).toBe('today 3:00'); // Sunday before 3
  });
  it('disabled → null', () => {
    expect(nextRuns({ ...S, smartShort: 'off', smartLong: 'off' }, new Date(2026, 9, 12)).short).toBeNull();
  });
});
