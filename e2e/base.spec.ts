import { expect, test } from '@playwright/test'

test('l\'app si apre con il carattere incluso', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Telecomando' })).toBeVisible()
  expect(await page.evaluate(async () => (await document.fonts.load('16px "Geist Variable"')).length)).toBeGreaterThan(0)
})

test('una pagina isolata si apre dal suo nome', async ({ page }) => {
  await page.goto('/?pagina=prova')
  await expect(page.getByRole('heading', { name: 'Pagina di prova' })).toBeVisible()
})
