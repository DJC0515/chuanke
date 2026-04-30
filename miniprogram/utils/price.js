/**
 * 分转元
 * @param {number} fen 价格（分）
 * @returns {string}
 */
function fenToYuan(fen) {
  return (Number(fen || 0) / 100).toFixed(2)
}

/**
 * 元字符串转分（用于提交云端）
 * @param {string|number} yuan
 * @returns {number}
 */
function yuanToFen(yuan) {
  const n = parseFloat(String(yuan || '').replace(/[^\d.]/g, ''))
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 100)
}

module.exports = { fenToYuan, yuanToFen }
