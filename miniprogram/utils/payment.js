const { call } = require('./request')

/**
 * 下单成功后的支付分流：模拟支付弹窗确认 / 真实 wx.requestPayment（待接入）
 * @param {object} createResData order.createDirect 返回的 data
 * @returns {Promise<{ ok: boolean, cancelled?: boolean, reason?: string }>}
 */
async function handleOrderPaymentAfterCreate(createResData) {
  const payment = createResData && createResData.payment
  if (!payment) {
    return { ok: true }
  }

  if (payment._isMock) {
    return handleMockPayment(createResData, 'order')
  }

  // 真实支付：捕获失败后回退为模拟支付
  return new Promise((resolve) => {
    wx.requestPayment({
      timeStamp: String(payment.timeStamp),
      nonceStr: String(payment.nonceStr),
      package: String(payment.package),
      signType: String(payment.signType || 'RSA'),
      paySign: String(payment.paySign),
      success: () => resolve({ ok: true }),
      fail: (err) => {
        // 真实支付失败（如资质未完成、参数不完整），回退为模拟流程
        console.warn('[payment] wx.requestPayment failed, fallback to mock', (err && err.errMsg) || 'unknown')
        resolve(handleMockPayment(createResData, 'order'))
      }
    })
  })
}

/**
 * 预约创建后的支付分流：模拟支付弹窗确认 / 真实 wx.requestPayment
 * @param {object} createResData booking.create 返回的 data
 * @returns {Promise<{ ok: boolean, cancelled?: boolean, reason?: string }>}
 */
async function handleBookingPaymentAfterCreate(createResData) {
  const payment = createResData && createResData.payment
  if (!payment) {
    return { ok: true }
  }

  if (payment._isMock) {
    return handleMockPayment(createResData, 'booking')
  }

  return new Promise((resolve) => {
    wx.requestPayment({
      timeStamp: String(payment.timeStamp),
      nonceStr: String(payment.nonceStr),
      package: String(payment.package),
      signType: String(payment.signType || 'RSA'),
      paySign: String(payment.paySign),
      success: () => resolve({ ok: true }),
      fail: (err) => {
        console.warn('[payment] wx.requestPayment failed, fallback to mock', (err && err.errMsg) || 'unknown')
        resolve(handleMockPayment(createResData, 'booking'))
      }
    })
  })
}

/** 模拟支付弹窗 */
function handleMockPayment(createResData, bizType) {
  const idField = bizType === 'booking' ? 'bookingId' : 'orderId'
  const actionName = 'confirmMockPayment'
  return new Promise((resolve) => {
    wx.showModal({
      title: '模拟支付',
      content: '当前为模拟微信支付流程，未真实扣款。正式申请服务商商户号并注入环境变量后，将调起真实微信支付。',
      confirmText: '完成支付',
      cancelText: '暂不支付',
      success: async (r) => {
        if (!r.confirm) {
          resolve({ ok: false, cancelled: true })
          return
        }
        try {
          const c = await call(
            bizType === 'booking' ? 'booking' : 'order',
            { action: actionName, [idField]: createResData[idField] },
            { loading: true, loadingText: '确认中...' }
          )
          if (c && c.code === 0) {
            resolve({ ok: true })
          } else {
            wx.showToast({ title: (c && c.message) || '确认失败', icon: 'none' })
            resolve({ ok: false, reason: (c && c.message) || 'confirm' })
          }
        } catch (e) {
          wx.showToast({ title: (e && e.message) || '网络异常', icon: 'none' })
          resolve({ ok: false, reason: 'network' })
        }
      }
    })
  })
}

module.exports = {
  handleOrderPaymentAfterCreate,
  handleBookingPaymentAfterCreate
}
