import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { app } from '../src/app.js'
import { closeSocketServer, initializeSocket } from '../src/config/socket.js'

function request(server, path) {
  const { port } = server.address()

  return new Promise((resolve, reject) => {
    http
      .get({ hostname: '127.0.0.1', port, path }, (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => {
          resolve({ statusCode: response.statusCode, body: JSON.parse(body) })
        })
      })
      .on('error', reject)
  })
}

test('health endpoints report server and database status', async () => {
  const server = http.createServer(app)
  initializeSocket(server)

  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })

  try {
    const legacyHealth = await request(server, '/api/health')
    const versionedHealth = await request(server, '/api/v1/health')

    assert.equal(legacyHealth.statusCode, 200)
    assert.equal(legacyHealth.body.success, true)
    assert.equal(legacyHealth.body.status, 'ok')
    assert.equal(typeof legacyHealth.body.database, 'string')
    assert.equal(typeof legacyHealth.body.environment, 'string')

    assert.equal(versionedHealth.statusCode, 200)
    assert.equal(versionedHealth.body.status, 'ok')
    assert.equal(versionedHealth.body.database, legacyHealth.body.database)
  } finally {
    await closeSocketServer()
    if (server.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  }
})
