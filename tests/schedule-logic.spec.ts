import { test, expect } from '@playwright/test';
import { applyTruckFilter, parseNtpcTime, projectTrip } from '../src/data/taipei.js';
import { taipeiWeekdayIdx } from '../src/data/staticData.js';

// Pure data-layer tests (no page). They must pass whatever timezone the test
// machine runs in — try `TZ=Australia/Sydney npx playwright test schedule-logic`.

const hm = (h: number, m = 0) => h * 60 + m;

// A trip whose first stop is far from the user and a later stop is right next to them.
const trip = {
  id: 'TP-TEST-中山-3-第1車',
  route: '中山區 中山-3',
  car: 'TEST',
  cityname: '中山區',
  lineid: '中山-3',
  stops: [
    { name: '遠的第一站', latlng: { lat: 25.06, lng: 121.53 }, arr: hm(16, 40), leave: hm(16, 48) },
    { name: '你家門口', latlng: { lat: 25.0478, lng: 121.5173 }, arr: hm(18, 20), leave: hm(18, 28) },
  ],
};
const home = { lat: 25.0479, lng: 121.5174 };

test.describe('parseNtpcTime', () => {
  test('treats the naive NTPC timestamp as Asia/Taipei (UTC+8)', () => {
    expect(parseNtpcTime('2026/12/21 11:18:53')?.toISOString()).toBe('2026-12-21T03:18:53.000Z');
    expect(parseNtpcTime('2026-12-21 11:18:53')?.toISOString()).toBe('2026-12-21T03:18:53.000Z');
  });

  test('still accepts ISO strings with an explicit offset, and rejects junk', () => {
    expect(parseNtpcTime('2026-12-21T11:18:53+08:00')?.toISOString()).toBe('2026-12-21T03:18:53.000Z');
    expect(parseNtpcTime('not a date')).toBeNull();
    expect(parseNtpcTime('')).toBeNull();
  });
});

test.describe('taipeiWeekdayIdx', () => {
  test('uses the Taipei calendar day, not the browser one', () => {
    // 2026-12-20 17:00Z = Mon 01:00 in Taipei (and Mon 04:00 in Sydney)
    expect(taipeiWeekdayIdx(new Date('2026-12-20T17:00:00Z'))).toBe(0);
    // 2026-12-20 15:00Z = Sun 23:00 in Taipei, but already Mon 02:00 in Sydney
    expect(taipeiWeekdayIdx(new Date('2026-12-20T15:00:00Z'))).toBe(6);
  });
});

test.describe('applyTruckFilter', () => {
  test('keeps runs with unknown waste types visible instead of implying they do not match', () => {
    const trucks = [
      { id: 'unknown', realtime: true, accepts: [] },
      { id: 'general', realtime: true, accepts: ['general'] },
    ];

    expect(applyTruckFilter(trucks, { source: 'all', types: ['recycle'] }).map((truck) => truck.id))
      .toEqual(['unknown']);
  });
});

test.describe('projectTrip', () => {
  test('uses the stop nearest the user, not the trip’s first stop', () => {
    const tr = projectTrip(trip, home, { nowMin: hm(11), dayIdx: 0 /* Mon */ });
    expect(tr?.currentStop).toBe('你家門口');
    expect(tr?.eta).toBe(hm(18, 20) - hm(11));
    expect(tr?.passedToday).toBe(false);
  });

  test('reports at_stop while the truck is at the user’s stop', () => {
    const tr = projectTrip(trip, home, { nowMin: hm(18, 25), dayIdx: 0 });
    expect(tr?.atStop).toBe(true);
    expect(tr?.eta).toBe(0);
  });

  test('on a no-collection day (Wed) nothing is due today', () => {
    const tr = projectTrip(trip, home, { nowMin: hm(11), dayIdx: 2 /* Wed */ });
    expect(tr?.passedToday).toBe(true);
    expect(tr?.eta).toBe(1440 + hm(18, 20) - hm(11)); // Thursday 18:20
  });

  test('after the stop has passed on Tue, the next run skips Wed and lands on Thu', () => {
    const tr = projectTrip(trip, home, { nowMin: hm(20), dayIdx: 1 /* Tue */ });
    expect(tr?.passedToday).toBe(true);
    expect(tr?.eta).toBe(2 * 1440 + hm(18, 20) - hm(20));
  });

  test('without a centre, picks the trip’s next upcoming stop', () => {
    const tr = projectTrip(trip, null, { nowMin: hm(17), dayIdx: 0 });
    expect(tr?.currentStop).toBe('你家門口');
  });
});
