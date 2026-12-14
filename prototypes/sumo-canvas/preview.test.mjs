// Run with node --test prototypes/sumo-canvas/preview.test.mjs after export.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

test('Nanjing replay shares a clock, vehicle counts and TLS across camera scales', async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1250, height: 780 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const folder = new URL('../../.traffic-pi/cache/canvas-lab/', import.meta.url);
    await page.goto(new URL('index.html', folder).href);
    const button = name => page.getByRole('button', { name, exact: true }).click();
    for (const view of ['路口', '全网', '片区', '车道']) {
      await button(view);
      assert.equal(await page.locator('#total').textContent(), '345');
      assert.equal(await page.locator('output').textContent(), '08:53 · 533 s');
      await page.screenshot({ path: `.traffic-pi/cache/canvas-lab/${view}.png` });
    }
    assert.deepEqual(await page.evaluate(() => [
      scene.frames.length, scene.frames[53].lights[scene.tls], scene.frames[55].lights[scene.tls],
      scene.frames.every(f => Array.from(f.roads.values()).reduce((a, r) => a + r.n, 0) + f.internal === f.cars.length),
    ]), [121, 'GGGGrrrrrrr', 'yyyGrrrrrrr', true]);
    await button('全网');
    const marker = await page.evaluate(() => markers[0]);
    assert.equal(marker.spot.count, 7);
    await page.mouse.click(marker.x, marker.y);
    assert.match(await page.locator('#inspect').textContent(), /停车 7 辆/);
    assert.equal(await page.locator('output').textContent(), '08:53 · 533 s');
    await page.screenshot({ path: '.traffic-pi/cache/canvas-lab/停车路段.png' });
    await button('路口');
    assert.match(await page.locator('#phase').textContent(), /2 s 后切换/);
    assert.equal(await page.locator('#bars span').count(), 11);
    assert.equal(await page.evaluate(() => scene.turns.filter(t => t.tls === scene.tls).length), 11);
    for (const layer of ['#decor', '#turns']) {
      const before = await page.locator('canvas').screenshot();
      await page.locator(layer).uncheck();
      assert.ok(!before.equals(await page.locator('canvas').screenshot()));
      await page.locator(layer).check();
    }
    const [x, y] = await page.evaluate(() => {
      const c = scene.frames[53].byId.get('bg_78');
      return [w / 2 + (c.x - cx) * z, h / 2 - (c.y - cy) * z];
    });
    await page.mouse.click(x, y);
    assert.match(await page.locator('#inspect').textContent(), /bg_78/);
    await page.mouse.wheel(0, 300);
    await page.waitForFunction(() => view === -1);
    assert.equal(await page.locator('output').textContent(), '08:53 · 533 s');
    await button('播放');
    await page.waitForFunction(() => second >= 535);
    await button('暂停');
    await page.locator('input[type=range]').press('End');
    assert.equal(await page.locator('output').textContent(), '10:00 · 600 s');
    await button('回到 533 s');
    assert.equal(await page.locator('output').textContent(), '08:53 · 533 s');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

