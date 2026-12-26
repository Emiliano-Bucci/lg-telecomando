import { expect, test } from '@playwright/test'

const viewports = [
  { width: 412, height: 915 },
  { width: 360, height: 740 },
]

test('tasti: misure dei bersagli', async ({ page }) => {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport)
    await page.goto('/?pagina=tasti')

    const buttons = page.getByRole('button')
    // Primary, secondary, round, repeating key and long-press element at least.
    await expect.poll(() => buttons.count()).toBeGreaterThanOrEqual(5)

    const count = await buttons.count()
    for (let i = 0; i < count; i++) {
      const button = buttons.nth(i)
      await expect(button).toBeVisible()
      const box = await button.boundingBox()
      const name = (await button.getAttribute('aria-label')) ?? (await button.innerText())
      expect(box, `button "${name}" at ${viewport.width}×${viewport.height} has no box`).not.toBeNull()
      expect(box!.width, `width of "${name}" at ${viewport.width}×${viewport.height}`).toBeGreaterThanOrEqual(48)
      expect(box!.height, `height of "${name}" at ${viewport.width}×${viewport.height}`).toBeGreaterThanOrEqual(48)
    }

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow, `horizontal scroll at ${viewport.width}×${viewport.height}`).toBeLessThanOrEqual(0)
  }
})
