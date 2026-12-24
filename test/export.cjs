// Run with node --test test/export.cjs. No host or real chat data needed.
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const ctx = new Proxy({ measureText: text => ({ width: text.length * 15 }) }, {
  get: (obj, key) => obj[key] ?? (() => {}),
})
const sandbox = {
  setTimeout, clearTimeout, DOMException,
  window: { __ModuleLoader__: { load: mod => mod.factory(() => ({})) } },
  document: { createElement: () => ({ getContext: () => ctx }) },
}
const source = fs.readFileSync(require.resolve('../client.js'), 'utf8')
vm.runInNewContext(source.replace('function apply(ctx)',
  'globalThis.api = { PHONE, DESKTOP, layoutPages, renderPage, saveBlob, saveBlobToHost, prepareFolder }; function apply(ctx)'), sandbox)
const api = sandbox.api

test('phone reflows and paginates without changing desktop dimensions', () => {
  function render(canvas) {
    const doc = { canvas, title: 'Demo', t: key => key, entries: [{ role: 'ai', text: '手机测试'.repeat(1200) }] }
    const pages = api.layoutPages(doc)
    for (const page of pages) {
      const image = api.renderPage(doc, page)
      assert.equal(image.width, canvas === api.PHONE ? 1170 : 1760)
      assert.ok(image.height <= canvas.LIMIT * canvas.SCALE)
    }
    return pages.length
  }
  assert.ok(render(api.PHONE) > render(api.DESKTOP))
})

test('folder writes avoid existing names and reject denied access', async () => {
  const files = new Map([['demo.png', 'old']])
  const folder = {
    queryPermission: async () => 'denied',
    requestPermission: async () => 'denied',
    async getFileHandle(name, options) {
      if (!options && !files.has(name)) throw new DOMException('', 'NotFoundError')
      return { createWritable: () => new WritableStream({ write: bytes => files.set(name, Buffer.from(bytes).toString()) }) }
    },
  }
  await assert.rejects(api.prepareFolder(folder, key => key), /folderError/)
  await api.saveBlob(new Blob(['new']), 'demo.png', folder)
  assert.equal(files.get('demo.png'), 'old')
  assert.equal(files.get('demo (1).png'), 'new')
})

test('only prompt on explicit authorization when needed', async () => {
  let calls = 0
  const folder = { queryPermission: async () => calls ? 'granted' : 'prompt', requestPermission: async () => { calls++; return 'granted' } }
  await api.prepareFolder(folder, String)
  await api.prepareFolder(folder, String)
  assert.equal(calls, 1)
  assert.equal((source.match(/requestPermission\(/g)||[]).length, 1)
  assert.equal((source.match(/\bselected: '/g)||[]).length, 2)
})

test('host-folder writes post the blob to the plugin route and surface host errors', async () => {
  const calls = []
  sandbox.fetch = async (url, init) => {
    calls.push([url, init])
    if (url.includes('fail.png')) return { ok: false, status: 403, json: async () => ({ ok: false, error: 'EACCES' }) }
    return { ok: true, status: 200, json: async () => ({ ok: true, value: { name: 'demo (1).png' } }) }
  }
  const blob = new Blob(['png-bytes'])
  const value = await api.saveBlobToHost(blob, 'demo.png', 'C:\\Exports\\share')
  assert.equal(value.name, 'demo (1).png')
  assert.equal(calls[0][0], '/api/share-chat-card/write?dir=C%3A%5CExports%5Cshare&name=demo.png')
  assert.equal(calls[0][1].method, 'POST')
  assert.equal(calls[0][1].credentials, 'same-origin')
  assert.equal(calls[0][1].body, blob)
  await assert.rejects(api.saveBlobToHost(blob, 'fail.png', 'C:\\Exports\\share'), /EACCES/)
})
