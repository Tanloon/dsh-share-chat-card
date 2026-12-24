const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const sandbox = {
  window: { __ModuleLoader__: { load: mod => mod.factory(() => ({})) } },
  document: { createElement: () => ({ getContext: () => ({
    measureText: s => ({ width: Array.from(s).reduce((n,c) => n + (c.codePointAt(0)>127 ? 15 : 8),0) }),
  }) }) },
}
const source = fs.readFileSync(require.resolve('../client.js'), 'utf8')
vm.runInNewContext(source.replace('function apply(ctx)',
  'globalThis.api = { PHONE, layoutPages, parseBlocks }; function apply(ctx)'), sandbox)
const { PHONE, layoutPages, parseBlocks } = sandbox.api
const table = '|推荐度|平台|福利|\n|---|---|---|\n'
function layout(text, options = {}) {
  const doc = { canvas: PHONE, title: 'Test', t: key => key, entries: [{ role: 'ai', text }], ...options }
  const pages = layoutPages(doc)
  let output = ''
  for (const page of pages) {
    assert.ok(page.height <= doc.canvas.LIMIT)
    for (const {line} of page.lines) for (const seg of line.segs) {
      assert.ok(line.x0 + seg.x + seg.w <= doc.canvas.W - doc.canvas.PAD + 0.1, seg.text)
      output += seg.text
    }
  }
  return { pages, output, width: doc.canvas.W }
}
test('column groups retain keys; repeat and long-image switches are effective', () => {
  const text = '|Key|A|B|C|D|\n|---|---|---|---|---|\n|Item|one|two|three|four|'
  const { output } = layout(text, { groupSize: 2 })
  assert.equal(output.match(/Item/g).length, 2)
  for (const value of ['one','two','three','four']) assert.ok(output.includes(value))
  const long = table + '|好|Test|OK|\n'.repeat(150)
  assert.equal(layout(long, { repeatHeader: false }).output.match(/推荐度/g).length, 1)
  assert.ok(layout(long, { longImage: true }).pages.length < layout(long).pages.length)
})
test('partial rows terminate and literal pipes remain in cells', () => {
  assert.equal(parseBlocks('|partial|')[0].type, 'paragraph')
  assert.equal(parseBlocks(table + '|a|b\\|c|`a|b`|')[0].rows[0].join(';'), 'a;b|c;`a|b`')
})
test('all PNG modes preserve a long unbroken cell', () => {
  for (const tableMode of ['auto','standard','wide','cards']) {
    const value = 'abcdef'.repeat(100) + '结尾'
    const {output,width} = layout(table + '|⭐⭐⭐⭐⭐|SCNet|' + value + '|', {tableMode})
    assert.equal(output.split('abcdef').length, 101)
    assert.ok(output.includes('结尾'))
    if (tableMode === 'wide') assert.ok(width > PHONE.W)
  }
})
test('continued grids repeat headers without duplicating or splitting ordinary rows', () => {
  const text = table + Array.from({length:180}, (_,i) => `|甲|ID${i};|${'测试'.repeat(14)}|`).join('\n')
  const {pages,output} = layout(text,{tableMode:'standard'})
  assert.ok(pages.length > 1)
  const seen = new Set()
  for (const page of pages) {
    const rows = page.lines.map(p=>p.line).filter(l=>l.rowKey)
    if (!rows.some(l=>!l.isHeader)) continue
    assert.ok(rows[0].isHeader)
    for (const key of new Set(rows.filter(l=>!l.isHeader).map(l=>l.rowKey))) {
      assert.ok(!seen.has(key)); seen.add(key)
    }
  }
  assert.equal(output.match(/ID\d+;/g).length,180)
})
