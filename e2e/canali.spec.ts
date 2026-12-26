import { expect, test } from '@playwright/test'

// The isolated page reads 800 channels, numbered 1 to 800, from the fake TV.
test('canali: elenco lungo', async ({ page }) => {
  const viewport = { width: 412, height: 915 }
  await page.setViewportSize(viewport)
  await page.goto('/?pagina=canali&canali=800')

  const search = page.getByRole('searchbox')
  const first = page.getByRole('button', { name: /^1\s/ })
  const last = page.getByRole('button', { name: /^800\s/ })
  await expect(first).toBeVisible()
  await expect(search).toBeInViewport()

  // Search at the bottom, within reach of the thumb.
  const before = await search.boundingBox()
  expect(before).not.toBeNull()
  expect(before!.y).toBeGreaterThan(viewport.height / 2)

  // The last of 800 channels can be reached by scrolling.
  await expect(last).not.toBeInViewport()
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport()

  // The search is still visible, at the same place, and does not cover the last row.
  await expect(search).toBeInViewport()
  const after = await search.boundingBox()
  const row = await last.boundingBox()
  expect(after).not.toBeNull()
  expect(row).not.toBeNull()
  expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1)
  expect(row!.y + row!.height).toBeLessThanOrEqual(after!.y + 1)

  // Nothing scrolls sideways.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})
