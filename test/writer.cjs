const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let api
async function load() {
  if (!api) api = await import(pathToFileURL(path.join(__dirname, '..', 'index.js')).href)
  return api
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'share-card-writer-'))
}

test('writeExportFile keeps earlier exports and only allows png/html basenames', async () => {
  api = await load()
  const dir = tempDir()
  try {
    assert.deepEqual(api.writeExportFile({ dir, name: 'demo.png', data: Buffer.from('first') }), { name: 'demo.png' })
    assert.deepEqual(api.writeExportFile({ dir, name: 'demo.png', data: Buffer.from('second') }), { name: 'demo (1).png' })
    assert.equal(fs.readFileSync(path.join(dir, 'demo.png'), 'utf8'), 'first')
    assert.equal(fs.readFileSync(path.join(dir, 'demo (1).png'), 'utf8'), 'second')
    assert.deepEqual(api.writeExportFile({ dir, name: 'page.html', data: Buffer.from('<html>') }), { name: 'page.html' })

    for (const name of ['../evil.png', 'sub/demo.png', 'sub\\demo.png', 'demo.txt', 'demo.png ', '.png', 'demo.png.']) {
      assert.throws(() => api.writeExportFile({ dir, name, data: Buffer.from('x') }), error => error.code === 'EINVAL', name)
    }
    assert.throws(() => api.writeExportFile({ dir: path.join(dir, 'missing'), name: 'demo.png', data: Buffer.from('x') }),
      error => error.code === 'ENOENT')
    assert.throws(() => api.writeExportFile({ dir, name: 'demo.png', data: Buffer.alloc(0) }),
      error => error.code === 'EEMPTY')
    assert.throws(() => api.writeExportFile({ dir: 'relative', name: 'demo.png', data: Buffer.from('x') }),
      error => error.code === 'EINVAL')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('write HTTP handler reads raw POST bodies and returns JSON results or errors', async () => {
  api = await load()
  const dir = tempDir()
  const server = http.createServer((req, res) => { void api.handleWriteRequest(req, res) })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const base = 'http://127.0.0.1:' + server.address().port
  try {
    const ok = await fetch(base + api.WRITE_ROUTE + '?dir=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent('demo.png'), {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from('png-bytes'),
    })
    assert.equal(ok.status, 200)
    assert.deepEqual(await ok.json(), { ok: true, value: { name: 'demo.png' } })
    assert.equal(fs.readFileSync(path.join(dir, 'demo.png'), 'utf8'), 'png-bytes')

    const again = await fetch(base + api.WRITE_ROUTE + '?dir=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent('demo.png'), {
      method: 'POST',
      body: Buffer.from('second'),
    })
    assert.deepEqual(await again.json(), { ok: true, value: { name: 'demo (1).png' } })

    const bad = await fetch(base + api.WRITE_ROUTE + '?dir=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent('demo.exe'), {
      method: 'POST',
      body: Buffer.from('x'),
    })
    assert.equal(bad.status, 400)
    assert.deepEqual(await bad.json(), { ok: false, error: 'EINVAL' })

    const missingDir = await fetch(base + api.WRITE_ROUTE + '?dir=' + encodeURIComponent(path.join(dir, 'gone')) + '&name=' + encodeURIComponent('demo.png'), {
      method: 'POST',
      body: Buffer.from('x'),
    })
    assert.equal(missingDir.status, 404)
    assert.deepEqual(await missingDir.json(), { ok: false, error: 'ENOENT' })

    const get = await fetch(base + api.WRITE_ROUTE + '?dir=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent('demo.png'))
    assert.equal(get.status, 405)
    assert.deepEqual(await get.json(), { ok: false, error: 'EMETHOD' })
    assert.equal(get.headers.get('allow'), 'POST')

    const raw = await fetch(base + api.WRITE_ROUTE + '?dir=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent('empty.png'), {
      method: 'POST',
      body: Buffer.alloc(0),
    })
    assert.equal(raw.status, 400)
    assert.deepEqual(await raw.json(), { ok: false, error: 'EEMPTY' })
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('apply registers one authenticated exact HTTP handler route and disposes it', async () => {
  api = await load()
  let route
  let disposed = false
  const webCtx = {
    effect: (callback) => {
      const off = callback()
      assert.equal(typeof off, 'function')
      off()
    },
    webServer: {
      register: (value) => {
        route = value
        return () => { disposed = true }
      },
    },
  }
  const ctx = { inject: (names, callback) => { assert.deepEqual(names, ['webServer']); callback(webCtx) } }
  api.apply(ctx)
  assert.equal(route.kind, 'exact')
  assert.equal(route.path, api.WRITE_ROUTE)
  assert.equal(route.auth, 'required')
  assert.equal(route.handler, api.handleWriteRequest)
  assert.equal(route.resource, undefined)
  assert.equal(disposed, true)
})
