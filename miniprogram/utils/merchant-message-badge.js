/**
 * 商户端「消息」Tab 未读角标（调用云函数 im.getMerchantUnreadTotal）
 */
function fetchMerchantUnreadCount(merchantId) {
  const mid = String(merchantId || '').trim()
  if (!mid) return Promise.resolve(0)
  return wx.cloud
    .callFunction({
      name: 'im',
      data: { action: 'getMerchantUnreadTotal', merchantId: mid }
    })
    .then((res) => {
      const r = res && res.result
      if (!r || r.code !== 0) return 0
      const n = Number((r.data && r.data.total) || 0)
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
    })
    .catch(() => 0)
}

/**
 * 刷新当前页底部「消息」角标（需 data.merchantId）
 */
function refreshMerchantMessageBadge(page) {
  if (!page || typeof page.setData !== 'function') return Promise.resolve()
  const mid = String((page.data && page.data.merchantId) || '').trim()
  if (!mid) {
    page.setData({ merchantMessageBadge: 0 })
    return Promise.resolve()
  }
  return fetchMerchantUnreadCount(mid).then((n) => {
    page.setData({ merchantMessageBadge: n })
  })
}

module.exports = {
  fetchMerchantUnreadCount,
  refreshMerchantMessageBadge
}
