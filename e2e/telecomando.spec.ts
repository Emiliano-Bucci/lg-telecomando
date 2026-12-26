import { expect, test, type Locator, type Page } from '@playwright/test'

const viewports = [
  { width: 412, height: 915 },
  { width: 360, height: 740 },
]

type Box = { x: number; y: number; width: number; height: number }

// The cross is drawn as four triangles around OK: their boxes overlap on purpose,
// so it is checked as one block, and each arrow with a point inside its own triangle.
const CROSS = ['Su', 'Giù', 'Sinistra', 'Destra', 'OK']

// Every key of the `telecomando` artboard, with the seven favorites and Modifica.
const KEYS: { name: string; exact: boolean }[] = [
  ...CROSS.map((name) => ({ name, exact: true })),
  ...['Indietro', 'Home', 'Muto', 'Scrivi', 'Numeri', 'Telecomando', 'App', 'Canali'].map((name) => ({ name, exact: true })),
  ...[
    'Alza il volume',
    'Abbassa il volume',
    'Canale su',
    'Canale giù',
    'Impostazioni della TV',
    'Ingressi',
    'Spegni la TV',
    'TV salotto',
    'Netflix',
    'Disney+',
    'Prime Video',
    'DAZN',
    'YouTube',
    'RaiPlay',
    'HDMI 1',
    'Modifica',
  ].map((name) => ({ name, exact: false })),
]

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

const union = (boxes: Box[]): Box => {
  const left = Math.min(...boxes.map((b) => b.x))
  const top = Math.min(...boxes.map((b) => b.y))
  const right = Math.max(...boxes.map((b) => b.x + b.width))
  const bottom = Math.max(...boxes.map((b) => b.y + b.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** True when the topmost element at (x, y) is the button itself or inside it. */
async function hits(page: Page, button: Locator, x: number, y: number) {
  const handle = await button.elementHandle()
  return page.evaluate(
    ({ el, x, y }) => {
      const top = document.elementFromPoint(x, y)
      return !!top && !!el && (el === top || el.contains(top))
    },
    { el: handle, x, y },
  )
}

test('telecomando: tutto a portata di pollice', async ({ page }) => {
  for (const viewport of viewports) {
    const at = `${viewport.width}×${viewport.height}`
    await page.setViewportSize(viewport)
    await page.goto('/?pagina=telecomando')

    const boxes = new Map<string, Box>()
    for (const key of KEYS) {
      const button = page.getByRole('button', { name: key.name, exact: key.exact })
      await expect(button, `key "${key.name}" at ${at}`).toHaveCount(1)
      await expect(button, `key "${key.name}" at ${at}`).toBeVisible()
      const box = await button.boundingBox()
      expect(box, `key "${key.name}" at ${at} has no box`).not.toBeNull()
      boxes.set(key.name, box!)
    }

    // No scrolling: the page fits the screen in both directions.
    const scroll = await page.evaluate(() => {
      const root = document.scrollingElement ?? document.documentElement
      return { x: root.scrollWidth - window.innerWidth, y: root.scrollHeight - window.innerHeight }
    })
    expect(scroll.y, `vertical scroll at ${at}`).toBeLessThanOrEqual(0)
    expect(scroll.x, `horizontal scroll at ${at}`).toBeLessThanOrEqual(0)

    // Every button of the page is whole on screen and big enough for a thumb.
    const all = page.getByRole('button')
    const count = await all.count()
    for (let i = 0; i < count; i++) {
      const button = all.nth(i)
      const name = (await button.getAttribute('aria-label')) ?? (await button.innerText())
      const box = await button.boundingBox()
      expect(box, `button "${name}" at ${at} has no box`).not.toBeNull()
      expect(box!.x, `left of "${name}" at ${at}`).toBeGreaterThanOrEqual(0)
      expect(box!.y, `top of "${name}" at ${at}`).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width, `right of "${name}" at ${at}`).toBeLessThanOrEqual(viewport.width + 0.5)
      expect(box!.y + box!.height, `bottom of "${name}" at ${at}`).toBeLessThanOrEqual(viewport.height + 0.5)
      expect(box!.width, `width of "${name}" at ${at}`).toBeGreaterThanOrEqual(48)
      expect(box!.height, `height of "${name}" at ${at}`).toBeGreaterThanOrEqual(48)
    }

    // No overlaps: the cross counts as one block, every other key stands alone.
    const blocks: [string, Box][] = [['croce', union(CROSS.map((n) => boxes.get(n)!))]]
    for (const [name, box] of boxes) if (!CROSS.includes(name)) blocks.push([name, box])
    for (let i = 0; i < blocks.length; i++) {
      for (let j = i + 1; j < blocks.length; j++) {
        const [a, boxA] = blocks[i]
        const [b, boxB] = blocks[j]
        expect(overlap(boxA, boxB), `"${a}" overlaps "${b}" at ${at}`).toBeLessThanOrEqual(1)
      }
    }

    // Nothing covers a key: its centre (for an arrow, a point in its own triangle) reaches it.
    for (const key of KEYS) {
      const button = page.getByRole('button', { name: key.name, exact: key.exact })
      const b = boxes.get(key.name)!
      const inset = Math.min(16, b.width / 4, b.height / 4)
      const point =
        key.name === 'Su'
          ? { x: b.x + b.width / 2, y: b.y + inset }
          : key.name === 'Giù'
            ? { x: b.x + b.width / 2, y: b.y + b.height - inset }
            : key.name === 'Sinistra'
              ? { x: b.x + inset, y: b.y + b.height / 2 }
              : key.name === 'Destra'
                ? { x: b.x + b.width - inset, y: b.y + b.height / 2 }
                : { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      expect(await hits(page, button, point.x, point.y), `"${key.name}" is covered at ${at}`).toBe(true)
    }
  }
})
