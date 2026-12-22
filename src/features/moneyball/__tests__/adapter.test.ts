import { describe, expect, it } from 'vitest';
import { parsePlayerStats } from '../../analytics/api/parse';
import { toBaseStats } from '../adapter';

describe('toBaseStats', () => {
  it('uses the 3DA the stats screens show, including averages the organiser entered by hand', () => {
    const rows = parsePlayerStats({ result: 0, stats: { p1: { score: 1200, darts: 60, a: 100, acnt: 1, oname: 'A' }, p2: { a: 100, acnt: 2, oname: 'B' } } });
    expect(toBaseStats(rows).map((row) => row.compositeStatsValue)).toEqual([80, 50]);
  });
});
