// Checks the address typed in the `ip-manuale` artboard.

export const ADDRESS_OUT_OF_RANGE = 'Indirizzo non valido: ogni numero va da 0 a 255.'
export const ADDRESS_BAD_SHAPE = 'Indirizzo non valido: servono quattro numeri separati da un punto.'

/** `null` when `value` is a valid IPv4 address, otherwise the message to show under the field. */
export function addressError(value: string): string | null {
  const parts = value.trim().split('.')
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) {
    // Four groups of digits, but one too long: the number is out of range, not the shape.
    if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) return ADDRESS_OUT_OF_RANGE
    return ADDRESS_BAD_SHAPE
  }
  if (parts.some((p) => Number(p) > 255)) return ADDRESS_OUT_OF_RANGE
  return null
}
