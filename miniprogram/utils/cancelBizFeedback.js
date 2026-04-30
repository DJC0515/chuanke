/**
 * 统一处理取消订单/预约的云函数结果（含退款失败 code 1003）
 */

function handleCancelApiResult(cancelRes, options = {}) {
  const okToast = options.okToast || '已取消'
  const onOk = options.onOk
  const refundFailTitle = options.refundFailTitle || '暂时无法取消'
  const refundFailFallback =
    options.refundFailFallback ||
    '退款未能完成，当前仍将保持原状态。请稍后再试或联系客服。'

  if (!cancelRes) {
    wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
    return
  }
  if (cancelRes.code === 0) {
    wx.showToast({ title: okToast, icon: 'success' })
    if (typeof onOk === 'function') onOk()
    return
  }
  if (cancelRes.code === 1003) {
    const msg = (cancelRes.message && String(cancelRes.message).trim()) || refundFailFallback
    wx.showModal({
      title: refundFailTitle,
      content: msg,
      showCancel: false,
      confirmText: '知道了'
    })
    return
  }
  wx.showToast({ title: cancelRes.message || '操作失败', icon: 'none', duration: 2800 })
}

module.exports = {
  handleCancelApiResult
}
