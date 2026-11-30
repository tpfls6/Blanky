import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_PUBLIC_ORIGIN, publicUrlFor } from '../src/platform/url.ts'

test('web links use the page origin', () => {
  assert.equal(publicUrlFor('/invite/a%20b', { native: false, origin: 'https://preview.example.app' }), 'https://preview.example.app/invite/a%20b')
  assert.equal(publicUrlFor('', { native: false, origin: 'http://127.0.0.1:5173' }), 'http://127.0.0.1:5173')
})

test('links made in the Android app point at the deployed web app, not https://localhost', () => {
  assert.equal(publicUrlFor('/schedule', { native: true, origin: 'https://localhost' }), DEFAULT_PUBLIC_ORIGIN + '/schedule')
  assert.equal(publicUrlFor('store/x', { native: true, origin: 'https://localhost', publicOrigin: 'https://blanky.example/' }), 'https://blanky.example/store/x')
  assert.equal(publicUrlFor('', { native: true, origin: 'https://localhost', publicOrigin: '  ' }), DEFAULT_PUBLIC_ORIGIN)
})
