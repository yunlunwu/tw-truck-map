import { test, expect } from '@playwright/test';
import { mockTaipeiApis } from './mocks';

// The tab bar / per-screen navigation only exists below the app's desktop
// breakpoint (App.jsx: isDesktop = vw >= 1200 renders a totally different
// dashboard instead). Pin these tests to a phone-sized viewport so they're
// exercising the same UI every run regardless of the project's own device
// defaults — see responsive-layout.spec.ts for the breakpoint itself.
test.use({ viewport: { width: 430, height: 900 } });

test.beforeEach(async ({ page }) => {
  await mockTaipeiApis(page);
});

test.describe('app shell', () => {
  test('loads on the map tab with the tab bar visible', async ({ page }) => {
    await page.goto('/');

    await expect(page).toHaveTitle(/Taipei Rubbish Truck Tracker/);
    await expect(page.getByPlaceholder('Search address or landmark…')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Map' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Times' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Search' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Guide' })).toBeVisible();
  });

  test('renders the mocked truck as running', async ({ page }) => {
    await page.goto('/');

    // Confirms the whole fetch → process → render pipeline: one truck was
    // stubbed in tests/mocks.ts, so this text is only correct if it made it
    // all the way from the mocked API response to the screen.
    await expect(page.getByText('Live · 1 running')).toBeVisible();
  });

  test('exposes an installable app manifest and shows the offline state', async ({ page }) => {
    await page.goto('/');

    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
    const manifest = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
    expect(manifest.display).toBe('standalone');

    await page.context().setOffline(true);
    await expect(page.getByRole('status')).toContainText('Offline');
  });

  test('uses cached Taipei data for up to seven days', async ({ page }) => {
    await page.goto('/');
    const fetchedAt = Date.now() - 3 * 24 * 60 * 60 * 1000;
    const cachedFetchedAt = await page.evaluate(async (timestamp) => {
      localStorage.setItem('tw-truck-map:raw:v2', JSON.stringify({
        ts: timestamp,
        data: {
          ntpcTrucks: [],
          taipeiTrips: [],
          taipeiStops: [],
          ntpcStops: null,
        },
      }));
      const { getCachedTaipeiData } = await import('/src/data/taipei.js');
      return getCachedTaipeiData()?.fetchedAt;
    }, fetchedAt);

    expect(cachedFetchedAt).toBe(fetchedAt);
  });

  test('sends one arrival notification per scheduled truck and place', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-21T03:00:00Z') });
    await page.addInitScript(() => {
      class MockNotification {
        static permission = 'granted';

        constructor(title, options) {
          const notifications = JSON.parse(localStorage.getItem('mock-notifications') || '[]');
          notifications.push({ title, options });
          localStorage.setItem('mock-notifications', JSON.stringify(notifications));
        }
      }
      Object.defineProperty(window, 'Notification', { configurable: true, value: MockNotification });
    });
    await page.route('**/api/taipei/api/v1/dataset/**', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          result: {
            count: 1,
            results: [{
              行政區: '大安區',
              里別: '永康里',
              路線: '大安-1',
              車號: 'TPE-ALERT',
              車次: '1',
              地點: '信義路一段',
              經度: '121.5173',
              緯度: '25.0478',
              抵達時間: '1102',
              離開時間: '1104',
            }],
          },
        }),
      }),
    );
    await page.goto('/');
    await page.getByRole('button', { name: 'Saved' }).click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByPlaceholder('Home').fill('Alert Home');
    await page.getByPlaceholder('臺北市大安區永康街47巷8號').fill('台北市大安區信義路一段1號');
    await page.locator('form').getByRole('button', { name: 'Add' }).click();
    await expect(page.getByText('Alert Home')).toBeVisible();
    await page.getByRole('button', { name: 'Enable arrival alerts for Alert Home', exact: true }).click();

    await expect.poll(() => page.evaluate(() => (
      JSON.parse(localStorage.getItem('mock-notifications') || '[]').length
    ))).toBe(1);
    await page.clock.fastForward(30000);
    await expect.poll(() => page.evaluate(() => (
      JSON.parse(localStorage.getItem('mock-notifications') || '[]').length
    ))).toBe(1);
  });

  test('shows truck waste type as unknown when the public data does not provide it', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Search' }).click();

    await expect(page.getByText('Type not provided').first()).toBeVisible();
  });

  test('keeps the last successful Taipei schedule update time when its API is unavailable', async ({ page }) => {
    const updatedAt = Date.now() - 30 * 60 * 1000;
    const formattedUpdate = new Date(updatedAt).toLocaleString('zh-TW', {
      hour12: false,
      timeZone: 'Asia/Taipei',
    });
    await page.addInitScript(({ key, value }) => {
      localStorage.setItem(key, JSON.stringify(value));
    }, {
      key: 'tw-truck-map:raw:v2',
      value: {
        ts: Date.now(),
        data: {
          ntpcTrucks: [],
          taipeiTrips: [],
          taipeiStops: [],
          ntpcStops: null,
          sourceUpdatedAt: { ntpc: updatedAt, taipei: updatedAt },
        },
      },
    });
    await page.route('**/api/taipei/**', (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }),
    );

    await page.goto('/');
    await page.getByRole('button', { name: 'Times' }).click();

    await expect(page.getByText(`Taipei timetable fetched ${formattedUpdate}`)).toBeVisible();
  });

  test('tab bar switches between screens', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('button', { name: 'Times' }).click();
    await expect(page.getByText("Today's collection times")).toBeVisible();

    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByPlaceholder('Enter suburb, route or number plate')).toBeVisible();

    await page.getByRole('button', { name: 'Saved' }).click();
    await expect(page.getByText('Saved places', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Guide' }).click();
    await expect(page.getByText('Sorting guide')).toBeVisible();

    await page.getByRole('button', { name: 'Map' }).click();
    await expect(page.getByPlaceholder('Search address or landmark…')).toBeVisible();
  });
});
