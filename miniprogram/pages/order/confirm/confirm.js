const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { paymentIntent } = require('../../../utils/payConfig')
const { handleOrderPaymentAfterCreate } = require('../../../utils/payment')
const { safeDecodeURIComponent } = require('../../../utils/safe-string')
const { markDirty } = require('../../../utils/cache-dirty')

const DEFAULT_COVER = 'https://dummyimage.com/400x400/f2f4f7/a5acb8&text=goods'
const MAX_QUANTITY = 999

function safeEncode(value) {
  return encodeURIComponent(String(value || ''))
}

function formatNow() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

Page({
  data: {
    productId: '',
    product: null,
    productCover: '',
    skuText: '',
    pickupAddressText: '',
    itemCount: 1,
    itemCountInput: '1',
    stockQuantity: 0,
    stockText: '',
    maxQuantity: 99,
    lineSubtotalText: '0.00',
    deliveryFeeText: '0.00',
    totalText: '0.00',
    submitting: false,
    remark: '',
    paymentIntent,
    paymentHintText: '',
    skuColor: '',
    skuId: ''
  },

  onLoad(options) {
    const productId = options.productId || ''
    const skuId = String(options.skuId || '').trim()
    const skuColor = safeDecodeURIComponent(String(options.skuColor || '').trim())
    const paymentHintText =
      paymentIntent === 'wechat'
        ? '当前仅支持微信支付（资质前为模拟支付参数）'
        : ''
    this.setData({ productId, paymentHintText, skuColor, skuId })
    if (productId) {
      this.loadProduct(productId)
    }
  },

  async loadProduct(productId) {
    const res = await call('product', { action: 'getDetail', productId })
    if (res && res.code === 0) {
      const product = res.data
      const images = Array.isArray(product.images) ? product.images : []
      const productCover = String(images[0] || '').trim() || DEFAULT_COVER
      const subtitle = String(product.subtitle || '').trim()
      const skuId = String(this.data.skuId || '').trim()
      let skuText = subtitle || '默认规格'
      let linePriceFen = Number(product.price || 0)
      let stockQuantity = Number(product.stock || 0)

      if (skuId && String(product.skuMode || '') === 'matrix' && Array.isArray(product.skus)) {
        const row = product.skus.find((s) => String(s._id) === skuId)
        if (row) {
          const parts = (row.specs || []).map((s) => `${s.specName}:${s.specValue}`)
          skuText = parts.length ? parts.join('；') : skuText
          linePriceFen = Number(row.price || linePriceFen)
          stockQuantity = Number(row.stock || 0)
        }
      } else {
        const colorFromDetail = String(this.data.skuColor || '').trim()
        skuText = colorFromDetail ? `颜色：${colorFromDetail}` : skuText
      }

      const maxQuantity = Math.min(MAX_QUANTITY, Math.max(1, stockQuantity))
      const stockText = stockQuantity > 0 ? `库存：${stockQuantity}件` : '暂时缺货'

      const pickupPoint = String(product.pickupPoint || '').trim()
      const shopName = String(product.merchant?.name || '').trim()
      let pickupAddressText = ''
      if (pickupPoint && shopName) {
        pickupAddressText = `${pickupPoint}（${shopName}）`
      } else if (pickupPoint) {
        pickupAddressText = pickupPoint
      } else if (shopName) {
        pickupAddressText = `校内自提点（${shopName}）`
      } else {
        pickupAddressText = '到店自提，详情请询卖家'
      }
      const lineSubtotalText = fenToYuan(linePriceFen)
      this.setData({
        product,
        productCover,
        skuText,
        pickupAddressText,
        stockQuantity,
        stockText,
        maxQuantity,
        lineSubtotalText
      })
      this.updateTotal()
    }
  },

  /** 根据当前数量和价格重新计算总价 */
  updateTotal() {
    const skuId = String(this.data.skuId || '').trim()
    const product = this.data.product || {}
    let productPrice = product.price || 0
    if (skuId && String(product.skuMode || '') === 'matrix' && Array.isArray(product.skus)) {
      const row = product.skus.find((s) => String(s._id) === skuId)
      if (row) productPrice = Number(row.price || productPrice)
    }
    const qty = this.clampQuantity(Number(this.data.itemCount || 1))
    const lineSubtotalText = fenToYuan(Number(productPrice || 0) * qty)
    this.setData({
      itemCount: qty,
      itemCountInput: String(qty),
      totalText: lineSubtotalText,
      lineSubtotalText
    })
  },

  /** 企业级数量校验：整数、范围、无非法字符 */
  clampQuantity(val) {
    const max = Math.max(1, this.data.maxQuantity || 99)
    if (!Number.isFinite(val) || val <= 0) return 1
    const intVal = Math.floor(val)
    return Math.max(1, Math.min(max, intVal))
  },

  onCountMinus() {
    const cur = Number(this.data.itemCount || 1)
    const next = Math.max(1, cur - 1)
    if (next === cur) return
    this.setData({ itemCount: next, itemCountInput: String(next) })
    this.updateTotal()
  },

  onCountPlus() {
    const max = this.data.maxQuantity
    const cur = Number(this.data.itemCount || 1)
    if (cur >= max) {
      wx.showToast({ title: `库存仅${max}件`, icon: 'none', duration: 1200 })
      return
    }
    const next = cur + 1
    this.setData({ itemCount: next, itemCountInput: String(next) })
    this.updateTotal()
  },

  /** 手动输入数量：失焦时校验 */
  onCountBlur(e) {
    const raw = String(e.detail.value || '').trim()
    const max = this.data.maxQuantity
    if (raw === '') {
      const cur = Number(this.data.itemCount || 1)
      this.setData({ itemCountInput: String(cur) })
      return
    }
    if (!/^[1-9]\d{0,2}$/.test(raw)) {
      wx.showToast({ title: '请输入1~999的正整数', icon: 'none', duration: 1500 })
      const cur = Number(this.data.itemCount || 1)
      this.setData({ itemCountInput: String(cur) })
      return
    }
    const val = Number(raw)
    if (val > max) {
      wx.showToast({ title: `库存不足，最多可购${max}件`, icon: 'none', duration: 1800 })
      this.setData({ itemCount: max, itemCountInput: String(max) })
      this.updateTotal()
      return
    }
    this.setData({ itemCount: val, itemCountInput: String(val) })
    this.updateTotal()
  },

  /** 输入中实时更新 data（不回写校验） */
  onCountInput(e) {
    const raw = String(e.detail.value || '')
    // 仅允许数字输入
    const filtered = raw.replace(/[^\d]/g, '').slice(0, 3)
    this.setData({ itemCountInput: filtered })
  },

  onRemarkInput(e) {
    this.setData({ remark: e.detail.value })
  },

  async submitOrder() {
    if (this.data.submitting) return
    if (!this.data.product?._id) {
      wx.showToast({ title: '商品信息异常', icon: 'none' })
      return
    }
    const qty = Number(this.data.itemCount || 1)
    const max = this.data.maxQuantity
    if (qty > max) {
      wx.showToast({ title: `库存仅${max}件，请减少数量`, icon: 'none' })
      return
    }
    if (qty < 1) {
      wx.showToast({ title: '数量不能为0', icon: 'none' })
      return
    }
    this.setData({ submitting: true })
    try {
      const payload = {
        action: 'createDirect',
        productId: this.data.product._id,
        quantity: qty,
        remark: this.data.remark,
        paymentIntent: this.data.paymentIntent
      }
      const sid = String(this.data.skuId || '').trim()
      if (sid) payload.skuId = sid
      const res = await call('order', payload, { loading: true, loadingText: '提交订单中...' })

      if (res && res.code === 0) {
        const product = this.data.product || {}
        const data = res.data || {}
        markDirty('profile:recentOrders')

        if (data.payment) {
          const payResult = await handleOrderPaymentAfterCreate(data)
          if (payResult.cancelled) {
            wx.showToast({ title: '订单已保留，可在「我的订单」待付款中继续或取消', icon: 'none', duration: 2800 })
            wx.redirectTo({ url: '/pages/order/list/list' })
            return
          }
          if (!payResult.ok) {
            const failUrl = `/pages/payment/result/result?status=fail&bizType=order&reasonText=${safeEncode(payResult.reason || '支付未完成')}&retryPath=${safeEncode(`/pages/order/confirm/confirm?productId=${this.data.product._id}`)}`
            wx.redirectTo({ url: failUrl })
            return
          }
        }

        const methodText = '微信支付'
        const resultUrl = `/pages/payment/result/result?status=success&bizType=order&amount=${safeEncode(this.data.totalText)}&no=${safeEncode(data.orderNo)}&orderId=${safeEncode(data.orderId)}&itemName=${safeEncode(product.name || '')}&paymentMethodText=${safeEncode(methodText)}&createTimeText=${safeEncode(formatNow())}`
        wx.redirectTo({ url: resultUrl })
        return
      }
      const failUrl = `/pages/payment/result/result?status=fail&bizType=order&reasonText=${safeEncode((res && res.message) || '支付超时，请重试')}&retryPath=${safeEncode(`/pages/order/confirm/confirm?productId=${this.data.product._id}`)}`
      wx.redirectTo({ url: failUrl })
    } catch (error) {
      const failUrl = `/pages/payment/result/result?status=fail&bizType=order&reasonText=${safeEncode((error && error.message) || '支付超时，请重试')}&retryPath=${safeEncode(`/pages/order/confirm/confirm?productId=${this.data.product._id}`)}`
      wx.redirectTo({ url: failUrl })
    } finally {
      this.setData({ submitting: false })
    }
  },

  fenToYuan
})
