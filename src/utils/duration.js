const UNIT_MS = {
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
}

export function durationToMs(value, fallbackMs) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }

  const match = String(value || '')
    .trim()
    .match(/^(\d+)(ms|s|m|h|d)?$/)

  if (!match) {
    return fallbackMs
  }

  return Number(match[1]) * UNIT_MS[match[2] || 'ms']
}
