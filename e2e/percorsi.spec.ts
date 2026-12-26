import { expect, test, type Locator, type Page } from '@playwright/test'

/** Titles of the favorites on the remote, in order, with Modifica at the end. */
const favoriteNames = (page: Page) => page.locator('.preferito .preferito-nome').allTextContents()

const tab = (page: Page, name: 'Telecomando' | 'App' | 'Canali') =>
  page.getByRole('navigation', { name: 'Sezioni' }).getByRole('button', { name, exact: true })

/** Keeps the finger on `target` until its item sheet opens, then lifts it. */
async function holdUntilSheet(page: Page, target: Locator, sheetName: string): Promise<Locator> {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  const sheet = page.getByRole('dialog', { name: sheetName })
  await expect(sheet).toBeVisible({ timeout: 3000 })
  await page.mouse.up()
  return sheet
}

test('percorso: dal primo avvio a un nuovo preferito', async ({ page }) => {
  // First run on the simulated TV: nothing paired, favorites never saved.
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Quale TV vuoi comandare?' })).toBeVisible()
  await page.getByRole('button', { name: /192\.168\.1\.42/ }).click()

  // Paired: the remote with the initial favorites.
  const initial = ['Netflix', 'Disney+', 'Prime Video', 'DAZN', 'YouTube', 'RaiPlay', 'HDMI 1']
  await expect.poll(() => favoriteNames(page)).toEqual([...initial, 'Modifica'])

  // Two favorites removed in the editor.
  await page.getByRole('button', { name: 'Modifica', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Preferiti' })).toBeVisible()
  for (const title of ['Netflix', 'Disney+']) {
    await page.getByRole('button', { name: `Togli ${title}`, exact: true }).click()
    await expect(page.getByRole('button', { name: `Togli ${title}`, exact: true })).toHaveCount(0)
  }
  await page.getByRole('button', { name: 'Fatto' }).click()
  await expect.poll(() => favoriteNames(page)).toEqual(['Prime Video', 'DAZN', 'YouTube', 'RaiPlay', 'HDMI 1', 'Modifica'])

  // One added from the App tab.
  await tab(page, 'App').click()
  await expect(page.getByRole('heading', { name: 'App', exact: true })).toBeVisible()
  const app = await holdUntilSheet(page, page.getByRole('button', { name: /Spotify/ }), 'Spotify')
  await app.getByRole('button', { name: /Aggiungi ai preferiti/ }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // One added from the Canali tab.
  await tab(page, 'Canali').click()
  await expect(page.getByRole('heading', { name: 'Canali', exact: true })).toBeVisible()
  const channel = await holdUntilSheet(page, page.getByRole('button', { name: /Canale 5/ }), '5, Canale 5')
  await channel.getByRole('button', { name: /Aggiungi ai preferiti/ }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Back on the remote: the initial ones left, then the two new ones.
  await tab(page, 'Telecomando').click()
  await expect
    .poll(() => favoriteNames(page))
    .toEqual(['Prime Video', 'DAZN', 'YouTube', 'RaiPlay', 'HDMI 1', 'Spotify', 'Canale 5', 'Modifica'])
})
