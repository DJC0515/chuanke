/**
 * 缓存失效标记（dirty flag）
 *
 * 背景：项目内使用 PageCache（基于 Storage）做“秒开”缓存，
 * 但订单/预约在创建/支付/状态变更后，相关页面若只读缓存会出现“需要手动刷新才更新”的体验问题。
 *
 * 方案：在关键写操作完成后写入 dirty 标记；页面 onShow 读取并消费该标记后强制刷新一次。
 */
const PREFIX = 'cache:dirty:'

function buildKey(name, scope = {}) {
  const n = String(name || '').trim()
  const s = scope && typeof scope === 'object' ? scope : {}
  const parts = Object.keys(s)
    .sort()
    .map((k) => `${k}=${encodeURIComponent(String(s[k] ?? ''))}`)
    .join('&')
  return parts ? `${PREFIX}${n}?${parts}` : `${PREFIX}${n}`
}

function markDirty(name, scope) {
  const key = buildKey(name, scope)
  try {
    wx.setStorageSync(key, { ts: Date.now() })
  } catch (e) {
    // storage 写入失败不应影响主流程
  }
}

function consumeDirty(name, scope) {
  const key = buildKey(name, scope)
  try {
    const row = wx.getStorageSync(key)
    if (row && typeof row === 'object' && Number(row.ts || 0) > 0) {
      wx.removeStorageSync(key)
      return Number(row.ts || 0)
    }
  } catch (e) {
    // ignore
  }
  return 0
}

module.exports = {
  buildDirtyKey: buildKey,
  markDirty,
  consumeDirty
}

