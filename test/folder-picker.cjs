const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const source = fs.readFileSync(require.resolve('../client.js'), 'utf8').replace(/\r\n/g, '\n')
const start = source.indexOf('      const changeFolder = async (reset) => {')
const end = source.indexOf('\n\n      useEffect(', start)
assert.ok(start >= 0 && end > start, 'changeFolder callback must remain extractable')
const callback = source.slice(start, end).replace('      const changeFolder', 'const changeFolder')

const messages = {
  pickFailed: '选择目录失败，可恢复默认下载',
  temporary: '目录仅本次有效，重开后请核对目录',
  folderSelected: '已记住目录，请先点「授权写入」',
  folderSaved: '已记住保存目录',
  ready: '已授权写入',
  resetFailed: '本次已恢复默认下载，未能清除旧设置',
}

function harness({ native = false, picker, pickFolder, preference = async () => {} } = {}) {
  const state = {
    choosing: false,
    folder: { name: 'previous' },
    folderPath: native ? 'C:\\previous' : '',
    status: null,
    activationAtPicker: null,
    saved: [],
  }
  const context = {
    state,
    nativeFolder: native,
    window: {
      showDirectoryPicker: (...args) => {
        assert.ok(picker, 'File System Access picker must not be called in native folder mode')
        state.activationAtPicker = context.navigator.userActivation.isActive
        return picker(...args)
      },
    },
    pickFolder,
    navigator: { userActivation: { isActive: true } },
    setChoosing: (value) => { state.choosing = value },
    setStatus: (value) => { state.status = value },
    setFolder: (value) => { state.folder = value },
    setFolderPath: (value) => { state.folderPath = value },
    folderPreference: async (value, key) => {
      state.saved.push([value, key])
      return preference(value, key)
    },
    t: (key) => messages[key] || key,
  }
  vm.runInNewContext(`${callback}; globalThis.changeFolder = changeFolder`, context)
  return { context, state, run: (reset = false) => context.changeFolder(reset) }
}

test('browser fallback invokes the FSA picker while the activation token is active', async () => {
  const h = harness({ picker: async (opts) => ({ name: 'mock-folder', queryPermission: async () => opts.mode === 'readwrite' ? 'granted' : 'prompt' }) })
  const pending = h.run()
  h.context.navigator.userActivation.isActive = false
  await pending
  assert.equal(h.state.activationAtPicker, true)
  assert.equal(h.state.folder.name, 'mock-folder')
  assert.equal(h.state.status.text, '已授权写入')
  assert.equal(h.state.choosing, false)
  assert.equal(h.state.saved.length, 1)
  assert.equal(h.state.saved[0][0].name, 'mock-folder')
  assert.equal(h.state.saved[0][1], undefined)
})

test('browser fallback reports NotAllowedError and preserves the prior folder', async () => {
  const h = harness({ picker: async () => { const error = new Error('blocked'); error.name = 'NotAllowedError'; throw error } })
  await h.run()
  assert.equal(h.state.status.text, '选择目录失败，可恢复默认下载 (NotAllowedError)')
  assert.equal(h.state.folder.name, 'previous')
  assert.equal(h.state.choosing, false)
})

test('browser fallback cancellation is quiet and leaves the folder unchanged', async () => {
  const h = harness({ picker: async () => { const error = new Error('cancel'); error.name = 'AbortError'; throw error } })
  await h.run()
  assert.equal(h.state.status.text, '')
  assert.equal(h.state.folder.name, 'previous')
})

test('browser fallback persistence failure keeps the selected handle for this dialog', async () => {
  const h = harness({ picker: async () => ({ name: 'mock-folder' }), preference: async () => { throw new Error('idb failed') } })
  await h.run()
  assert.equal(h.state.folder.name, 'mock-folder')
  assert.match(h.state.status.text, /目录仅本次有效/)
})

test('native folder mode remembers the returned path without asking for FSA permission', async () => {
  const h = harness({ native: true, pickFolder: async () => 'C:\\Exports\\share' })
  await h.run()
  assert.equal(h.state.folderPath, 'C:\\Exports\\share')
  assert.equal(h.state.status.text, '已记住保存目录')
  assert.equal(h.state.status.tone, 'ok')
  assert.equal(h.state.choosing, false)
  assert.deepEqual(h.state.saved, [['C:\\Exports\\share', 'folderPath']])
  assert.equal(h.state.folder.name, 'previous')
})

test('native folder cancellation leaves the previous path and shows no error', async () => {
  const h = harness({ native: true, pickFolder: async () => null })
  await h.run()
  assert.equal(h.state.folderPath, 'C:\\previous')
  assert.equal(h.state.status.text, '')
  assert.equal(h.state.choosing, false)
  assert.deepEqual(h.state.saved, [])
})

test('native folder picker failure keeps the previous path and names the error', async () => {
  const h = harness({ native: true, pickFolder: async () => { const error = new Error('blocked'); error.name = 'NotAllowedError'; throw error } })
  await h.run()
  assert.equal(h.state.folderPath, 'C:\\previous')
  assert.equal(h.state.status.text, '选择目录失败，可恢复默认下载 (NotAllowedError)')
  assert.equal(h.state.choosing, false)
})

test('native folder persistence failure keeps the path for this dialog', async () => {
  const h = harness({ native: true, pickFolder: async () => 'C:\\Exports\\share', preference: async () => { throw new Error('idb failed') } })
  await h.run()
  assert.equal(h.state.folderPath, 'C:\\Exports\\share')
  assert.equal(h.state.status.text, '目录仅本次有效，重开后请核对目录 (Error)')
  assert.equal(h.state.choosing, false)
})

test('native reset clears the path and removes only the folderPath preference', async () => {
  let picked = false
  const h = harness({ native: true, pickFolder: async () => { picked = true; return 'C:\\elsewhere' } })
  await h.run(true)
  assert.equal(picked, false)
  assert.equal(h.state.folderPath, '')
  assert.equal(h.state.status.text, '')
  assert.equal(h.state.choosing, false)
  assert.deepEqual(h.state.saved, [[null, 'folderPath']])
})
