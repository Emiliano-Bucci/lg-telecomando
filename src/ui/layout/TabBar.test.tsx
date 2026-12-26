import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import { TabBar, type Tab } from './TabBar'

test('barra: indica la scheda corrente', async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn()

  function Harness() {
    const [current, setCurrent] = useState<Tab>('remote')
    return (
      <TabBar
        current={current}
        onSelect={(tab) => {
          onSelect(tab)
          setCurrent(tab)
        }}
      />
    )
  }
  render(<Harness />)

  const nav = screen.getByRole('navigation')
  const remote = within(nav).getByRole('button', { name: 'Telecomando' })
  const apps = within(nav).getByRole('button', { name: 'App' })
  const channels = within(nav).getByRole('button', { name: 'Canali' })

  expect(remote).toHaveAttribute('aria-current', 'page')
  expect(apps).not.toHaveAttribute('aria-current', 'page')
  expect(channels).not.toHaveAttribute('aria-current', 'page')

  await user.click(apps)
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelect).toHaveBeenCalledWith('apps')
  expect(apps).toHaveAttribute('aria-current', 'page')
  expect(remote).not.toHaveAttribute('aria-current', 'page')

  await user.click(channels)
  expect(onSelect).toHaveBeenLastCalledWith('channels')
  expect(channels).toHaveAttribute('aria-current', 'page')
  expect(apps).not.toHaveAttribute('aria-current', 'page')
})
