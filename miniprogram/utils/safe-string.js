/**
 * 安全解码 URL query 中的字符串，非法 % 序列时不抛错（避免整页白屏）。
 */
function safeDecodeURIComponent(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  try {
    return decodeURIComponent(s)
  } catch (e) {
    return s
  }
}

/**
 * 店铺名等展示用解码；空串时返回 fallback，解码失败时回退原串或 fallback。
 * @param {string} raw
 * @param {string} [fallback='店铺主页']
 */
function safeDecodeMerchantName(raw, fallback = '店铺主页') {
  const fb = String(fallback || '店铺主页')
  const s = String(raw || '').trim()
  if (!s) return fb
  try {
    return decodeURIComponent(s)
  } catch (e) {
    return s || fb
  }
}

module.exports = {
  safeDecodeURIComponent,
  safeDecodeMerchantName
}
