import { expect, test } from '@playwright/test'

const STATES = ['connecting', 'off', 'waking', 'slow', 'unreachable']

test('stati: niente si sposta da una schermata all’altra', async ({ page }) => {
  for (const viewport of [
    { width: 412, height: 915 },
    { width: 360, height: 740 },
    { width: 360, height: 640 },
  ]) {
    await page.setViewportSize(viewport)
    await page.clock.install()
    await page.goto('/?pagina=stati')
    await page.waitForFunction(() => 'stato' in window)
    await page.evaluate(() => document.fonts.ready)
    const places: unknown[] = []
    for (const state of STATES) {
      const at = `${state} at ${viewport.width}×${viewport.height}`
      await page.evaluate((s) => (window as unknown as { stato: (s: string) => void }).stato(s), state === 'slow' ? 'waking' : state)
      if (state === 'slow') {
        await page.clock.fastForward(11_000)
        await expect(page.getByText(/staccale la corrente/)).toBeVisible()
      }
      await expect(page.locator('.stato-tasti button').first()).toBeVisible()
      await page.waitForTimeout(300) // colour transition of the disc
      const colors = await page.locator('.disco').evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor])
      if (state === 'off') expect(colors, 'the icon shows on the disc').toEqual(['rgb(15, 16, 18)', 'rgb(243, 243, 244)'])
      const box = async (selector: string) => (await page.locator(selector).last().boundingBox())!
      const [disc, title, text, keys, last] = [
        await box('.disco'),
        await box('.stato-testo h1'),
        await box('.stato-testo'),
        await box('.stato-tasti'),
        await box('.stato-tasti button'),
      ]
      places.push([disc, title.y, text.y, text.height, keys, last.y])
      expect(places.at(-1), at).toEqual(places[0])
      expect(text.y + text.height, `text over the keys, ${at}`).toBeLessThanOrEqual(last.y - 8)
      expect(last.y + last.height, `bottom, ${at}`).toBeLessThanOrEqual(viewport.height - 16)
    }
  }
})

test('scrivi: dal telecomando al campo della TV', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /192\.168\.1\.42/ }).click()
  await page.getByRole('button', { name: 'Scrivi', exact: true }).click()
  const input = page.getByRole('textbox', { name: 'Testo per la TV' })
  await expect(input).toBeFocused()
  await input.pressSequentially('il gattopardo')
  await expect(input).toHaveValue('il gattopardo')
  await page.getByRole('button', { name: 'Invio' }).click()
  await expect(input).toHaveValue('')
  await page.goBack()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
