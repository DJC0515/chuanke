/**
 * 用户取消订单/预约时，若微信退款链路失败，将底层异常转为可读中文说明。
 * 业务文档保持原状态，仅通过 message 告知用户原因与后续建议。
 *
 * 单源维护：修改后请执行 node scripts/sync-payment-records.js 同步到 order、booking 云函数目录。
 */

function stateHint(entity) {
  return entity === 'booking' ? '预约仍保持原状态' : '订单仍保持原状态'
}

/**
 * @param {unknown} error 原始异常
 * @param {'order'|'booking'} entity 业务类型，用于结尾提示用语
 */
function formatCancelRefundUserMessage(error, entity = 'order') {
  const hint = stateHint(entity)
  const raw = String((error && error.message) || error || '').trim()
  if (!raw) return `退款未能完成，请稍后重试。${hint}。`

  const lower = raw.toLowerCase()

  if (
    raw.includes('out_refund_no') &&
    (raw.includes('responseSnapshot') || raw.includes('responsesnapshot'))
  ) {
    return `退款结果写入失败，请稍后重试。若多次失败请联系客服；${hint}。`
  }

  if (
    lower.includes('-502001') ||
    lower.includes('database request fail') ||
    lower.includes('document.update:fail')
  ) {
    return `账单同步异常，暂无法完成取消与退款。请稍后重试；${hint}。`
  }

  if (/[\u4e00-\u9fa5]/.test(raw) && raw.length <= 120) {
    if (raw.includes('仍保持原状态') || raw.includes('保持原状态')) return raw
    return `${raw}（${hint}）`
  }

  if (raw.length > 100) {
    return `退款处理失败，请稍后重试。${hint}；若持续失败请联系客服。`
  }

  return `${raw}（${hint}）`
}

module.exports = {
  formatCancelRefundUserMessage
}
