import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { AppIcon } from './AppIcon'

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

test('icona app: iniziale di riserva', () => {
  // No icon: the initial of the title, in capitals.
  const first = render(<AppIcon title="netflix" />)
  expect(screen.getByText('N')).toBeInTheDocument()
  expect(first.container.querySelector('img')).toBeNull()
  first.unmount()

  // An icon that loads: the image, no initial.
  const second = render(<AppIcon title="RaiPlay" icon={PIXEL} />)
  const img = second.container.querySelector('img')
  expect(img).not.toBeNull()
  expect(img).toHaveAttribute('src', PIXEL)
  expect(screen.queryByText('R')).toBeNull()

  // The icon fails to load: the initial takes its place.
  fireEvent.error(img as HTMLImageElement)
  expect(screen.getByText('R')).toBeInTheDocument()
  expect(second.container.querySelector('img')).toBeNull()
})
