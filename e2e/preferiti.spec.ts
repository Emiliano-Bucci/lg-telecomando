import { expect, test, type Page } from '@playwright/test'

/** Order shown on screen, read from the drag handles ("Sposta <titolo>"). */
async function shownOrder(page: Page): Promise<string[]> {
  const labels = await page.getByRole('button', { name: /^Sposta / }).evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-label') ?? ''),
  )
  return labels.map((label) => label.replace(/^Sposta /, ''))
}

test('preferiti: trascina per riordinare', async ({ page }) => {
  await page.goto('/?pagina=preferiti')
  await expect(page.getByRole('heading', { name: 'Preferiti' })).toBeVisible()
  await expect.poll(() => page.getByRole('button', { name: /^Sposta / }).count()).toBeGreaterThanOrEqual(4)

  const before = await shownOrder(page)
  const [first, , , fourth] = before

  // Drag the first handle down onto the fourth row, with small pointer steps.
  const from = await page.getByRole('button', { name: `Sposta ${first}`, exact: true }).boundingBox()
  const to = await page.getByRole('button', { name: `Sposta ${fourth}`, exact: true }).boundingBox()
  expect(from).not.toBeNull()
  expect(to).not.toBeNull()
  const startX = from!.x + from!.width / 2
  const startY = from!.y + from!.height / 2
  const endY = to!.y + to!.height / 2 + 4

  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX, startY + 8, { steps: 4 })
  await page.mouse.move(startX, endY, { steps: 20 })
  await page.mouse.up()

  // The dragged favorite moved down; the others keep their relative order.
  await expect.poll(() => shownOrder(page)).not.toEqual(before)
  const after = await shownOrder(page)
  expect([...after].sort()).toEqual([...before].sort())
  expect(after.indexOf(first)).toBeGreaterThanOrEqual(2)
  expect(after.filter((t) => t !== first)).toEqual(before.filter((t) => t !== first))
  await expect(page.getByRole('alert')).toHaveCount(0)

  // The new order was saved: opening the page again shows it.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Preferiti' })).toBeVisible()
  await expect.poll(() => shownOrder(page)).toEqual(after)
})
