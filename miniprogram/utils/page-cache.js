/**
 * 页面级轻量缓存（wx.setStorageSync）
 * 企业级：短 TTL 缓存 + 后台刷新，兼顾秒开速度与数据新鲜度
 */
const DEFAULT_TTL_MS = 30 * 1000

function safeJsonStringify(obj) {
  try { return JSON.stringify(obj || {}) } catch (e) { return '' }
}

function buildKey(prefix, params) {
  const p = String(prefix || '').trim()
  const tail = params ? safeJsonStringify(params) : ''
  return tail ? `${p}:${tail}` : p
}

function getRaw(key) {
  const row = wx.getStorageSync(key)
  return row && typeof row === 'object' ? row : null
}

function isFresh(row, ttlMs) {
  if (!row) return false
  const ts = Number(row.updateTime || 0)
  if (!ts) return false
  return Date.now() - ts <= Math.max(0, Number(ttlMs || DEFAULT_TTL_MS))
}

function get(key, ttlMs) {
  const row = getRaw(key)
  if (!isFresh(row, ttlMs)) return null
  return row.data
}

function getEvenIfStale(key) {
  const row = getRaw(key)
  return row ? row.data : null
}

function set(key, data) {
  wx.setStorageSync(key, { data, updateTime: Date.now() })
}

function merge(key, partial) {
  const cur = getRaw(key) || {}
  const nextData = { ...(cur.data || {}), ...(partial || {}) }
  set(key, nextData)
  return nextData
}

/** 失效指定缓存 */
function invalidate(key) {
  try { wx.removeStorageSync(key) } catch (e) {}
}

module.exports = {
  buildKey, get, getEvenIfStale, set, merge, isFresh, invalidate
}
