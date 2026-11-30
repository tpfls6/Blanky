import assert from 'node:assert/strict'
import test from 'node:test'
import { DEVICE_TOUCH_INTERVAL, deviceTouchDue } from '../src/services/devices/due.ts'

test('a device reports on first start, after an update and twice a day at most', () => {
  const now = 1_000_000_000
  assert.equal(deviceTouchDue(null, 'v1', now), true)
  assert.equal(deviceTouchDue('v1|' + now, 'v1', now + 1000), false)
  assert.equal(deviceTouchDue('v1|' + now, 'v2', now + 1000), true)
  assert.equal(deviceTouchDue('v1|' + now, 'v1', now + DEVICE_TOUCH_INTERVAL), true)
  assert.equal(deviceTouchDue('garbage', 'v1', now), true)
})
