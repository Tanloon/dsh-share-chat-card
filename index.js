/**
 * Host half of the share-chat-card bundle.
 *
 * Chat data stays in the browser: the Client module reads the conversation
 * through the slot's `useChat` hook and renders the export locally. The Host
 * only provides one small local helper for the "fixed export folder" feature:
 * it writes an already-rendered blob to the directory the user picked with the
 * Host-native directory dialog.
 */
import fs from 'node:fs'
import path from 'node:path'

export const WRITE_ROUTE = '/api/share-chat-card/write'
export const MAX_EXPORT_BYTES = 256 * 1024 * 1024
const MAX_NAME_LENGTH = 180
const ALLOWED_EXTENSIONS = new Set(['.png', '.html'])

function codedError(code) {
  const error = new Error(code)
  error.code = code
  return error
}

function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(text)
}

function errorStatus(code) {
  switch (code) {
    case 'EINVAL':
    case 'EEMPTY':
    case 'EBODY':
    case 'ENOTDIR':
      return 400
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return 403
    case 'ENOENT':
      return 404
    case 'EEXIST':
      return 409
    case 'ENOSPC':
      return 507
    case 'E2BIG':
      return 413
    default:
      return 500
  }
}

function checkName(name) {
  if (typeof name !== 'string' || !name || name.length > MAX_NAME_LENGTH) return 'EINVAL'
  if (name === '.' || name === '..' || /[\\/\u0000-\u001f]/.test(name)) return 'EINVAL'
  if (path.basename(name) !== name) return 'EINVAL'
  if (name !== name.trim()) return 'EINVAL'
  if (!ALLOWED_EXTENSIONS.has(path.extname(name).toLowerCase())) return 'EINVAL'
  return ''
}

/**
 * Write one export file into an existing directory without overwriting an
 * earlier export. Returns the final basename (a " (n)" suffix is added when
 * needed). Only .png and .html files are accepted.
 */
export function writeExportFile({ dir, name, data }) {
  if (typeof dir !== 'string' || !dir || !path.isAbsolute(dir)) throw codedError('EINVAL')
  const invalid = checkName(name)
  if (invalid) throw codedError(invalid)
  if (!Buffer.isBuffer(data) || data.byteLength === 0) throw codedError('EEMPTY')
  if (data.byteLength > MAX_EXPORT_BYTES) throw codedError('E2BIG')

  let stat
  try {
    stat = fs.statSync(dir)
  } catch (error) {
    throw codedError(error.code || 'ENOENT')
  }
  if (!stat.isDirectory()) throw codedError('ENOTDIR')

  const ext = path.extname(name)
  const stem = name.slice(0, -ext.length)
  const resolvedDir = path.resolve(dir)
  for (let index = 0; index < 1000; index += 1) {
    const candidate = index ? `${stem} (${index})${ext}` : name
    const full = path.join(resolvedDir, candidate)
    if (path.dirname(path.resolve(full)) !== resolvedDir) throw codedError('EINVAL')
    let fd
    try {
      fd = fs.openSync(full, 'wx')
    } catch (error) {
      if (error.code === 'EEXIST') continue
      throw codedError(error.code || 'EWRITE')
    }
    try {
      fs.writeFileSync(fd, data)
      fs.closeSync(fd)
      return { name: candidate }
    } catch (error) {
      try { fs.closeSync(fd) } catch {}
      try { fs.unlinkSync(full) } catch {}
      throw codedError(error.code || 'EWRITE')
    }
  }
  throw codedError('EEXIST')
}

async function readRequestBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > MAX_EXPORT_BYTES) throw codedError('E2BIG')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks, size)
}

/**
 * HTTP handler for POST {route}?dir=<absolute path>&name=<file name>.
 * The directory comes from the Host-native picker the user just used; the
 * route itself is registered with auth "required" so only this authenticated
 * client can call it. A plain `handler` (not a `resource`) is required because
 * the WebServer only dispatches GET and HEAD to resource routes.
 */
export async function handleWriteRequest(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'EMETHOD' }, { allow: 'POST' })
    return
  }
  try {
    let url
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      sendJson(res, 400, { ok: false, error: 'EINVAL' })
      return
    }
    const dir = url.searchParams.get('dir') || ''
    const name = url.searchParams.get('name') || ''
    const declared = Number(req.headers['content-length'] || 0)
    if (Number.isFinite(declared) && declared > MAX_EXPORT_BYTES) {
      sendJson(res, 413, { ok: false, error: 'E2BIG' })
      return
    }
    let data
    try {
      data = await readRequestBody(req)
    } catch (error) {
      const code = error && error.code === 'E2BIG' ? 'E2BIG' : 'EBODY'
      sendJson(res, code === 'E2BIG' ? 413 : 400, { ok: false, error: code })
      return
    }
    if (data.byteLength === 0) {
      sendJson(res, 400, { ok: false, error: 'EEMPTY' })
      return
    }
    try {
      sendJson(res, 200, { ok: true, value: writeExportFile({ dir, name, data }) })
    } catch (error) {
      const code = error && error.code ? error.code : 'EWRITE'
      sendJson(res, errorStatus(code), { ok: false, error: code })
    }
  } catch {
    try {
      sendJson(res, 500, { ok: false, error: 'EWRITE' })
    } catch {}
  }
}

export function apply(ctx) {
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const dispose = webCtx.webServer.register({
        kind: 'exact',
        path: WRITE_ROUTE,
        auth: 'required',
        handler: handleWriteRequest,
      })
      return () => {
        try {
          if (typeof dispose === 'function') dispose()
        } catch {}
      }
    }, 'share-chat-card: export folder writer')
  })
}
