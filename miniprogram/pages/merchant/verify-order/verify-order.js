const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { guardRole } = require('../../../utils/role-guard')
const { getMerchantId } = require('../../../utils/app-session')
const { safeDecodeURIComponent } = require('../../../utils/safe-string')
const { markDirty } = require('../../../utils/cache-dirty')

const STATUS_TEXT_MAP = {
  pending_pickup: '待自提',
  completed: '已完成',
  cancelled: '已取消',
  unpaid: '待支付',
  refunded: '已退款'
}

const STATUS_CLASS_MAP = {
  pending_pickup: 'status-pending',
  completed: 'status-completed',
  cancelled: 'status-cancelled',
  unpaid: 'status-unpaid',
  refunded: 'status-refunded'
}

const QUERY_SUCCESS_TOAST = '订单查询成功'
const VERIFY_SUCCESS_TOAST = '订单核销成功'

function parsePickupCode(rawText) {
  const raw = String(rawText || '').trim()
  if (!raw) return { pickupCode: '', merchantId: '' }

  // 1) 纯6位数字直接返回
  if (/^\d{6}$/.test(raw)) return { pickupCode: raw, merchantId: '' }

  // 2) 尝试从 URL 查询参数中提取 pickupCode/code
  const queryIndex = raw.indexOf('?')
  if (queryIndex >= 0) {
    const queryString = raw.slice(queryIndex + 1)
    const pairs = queryString.split('&')
    let pickupCode = ''
    let merchantId = ''
    for (let i = 0; i < pairs.length; i += 1) {
      const pair = pairs[i]
      const eqIndex = pair.indexOf('=')
      if (eqIndex <= 0) continue
      const key = safeDecodeURIComponent(pair.slice(0, eqIndex))
      const value = safeDecodeURIComponent(pair.slice(eqIndex + 1))
      if ((key === 'pickupCode' || key === 'code') && /^\d{6}$/.test(value)) pickupCode = value
      if (key === 'merchantId' && value) merchantId = value
    }
    if (pickupCode) return { pickupCode, merchantId }
  }

  // 3) 支持 JSON 文本：{"pickupCode":"123456"} 或 {"c":"123456","m":"merchant_xxx"}
  try {
    const json = JSON.parse(raw)
    const code = String((json && (json.pickupCode || json.code || json.c)) || '').trim()
    const merchantId = String((json && (json.merchantId || json.m)) || '').trim()
    if (/^\d{6}$/.test(code)) return { pickupCode: code, merchantId }
  } catch (e) {
    // 非 JSON 场景忽略
  }

  // 4) 兜底：提取任意位置出现的6位数字
  const match = raw.match(/(\d{6})/)
  return { pickupCode: match ? match[1] : '', merchantId: '' }
}

function normalizePickupCodeInput(text) {
  const raw = String(text || '')
  const digits = raw.replace(/\D/g, '')
  return digits.slice(0, 6)
}

Page({
  data: {
    merchantId: '',
    pickupCode: '',
    currentOrder: null,
    querying: false,
    verifying: false,
    scanning: false,
    scanResultText: '',
    queryAttempted: false,
    queryMessage: '',
    verifyDialogVisible: false,
    verifyDialogMessage: ''
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const app = getApp()
    const merchantId = String(options.merchantId || '').trim()
    const pickupCode = String(options.pickupCode || '').trim()
    this.setData({
      merchantId: merchantId || getMerchantId(app),
      pickupCode: pickupCode || this.data.pickupCode
    })
    if (pickupCode) {
      this.onQueryTap()
    }
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const nextMerchantId = getMerchantId(getApp())
    if (!nextMerchantId || nextMerchantId === this.data.merchantId) return
    this.setData({
      merchantId: nextMerchantId,
      currentOrder: null,
      queryAttempted: false,
      queryMessage: ''
    })
  },

  onMerchantIdInput(e) {
    const nextMerchantId = String(e.detail.value || '').trim()
    if (nextMerchantId !== this.data.merchantId) {
      this.setData({
        merchantId: nextMerchantId,
        currentOrder: null,
        queryAttempted: false,
        queryMessage: ''
      })
      return
    }
    this.setData({ merchantId: nextMerchantId })
  },

  onMerchantIdConfirm() {
    this.onQueryTap()
  },

  onPickupCodeInput(e) {
    const nextPickupCode = normalizePickupCodeInput(e.detail.value || '')
    if (nextPickupCode !== this.data.pickupCode) {
      this.setData({
        pickupCode: nextPickupCode,
        currentOrder: null,
        queryAttempted: false,
        queryMessage: ''
      })
      return
    }
    this.setData({ pickupCode: nextPickupCode })
  },

  onPickupCodeConfirm() {
    this.onQueryTap()
  },

  onManualSearch() {
    this.onQueryTap()
  },

  onScanPickupCodeTap() {
    if (this.data.scanning) return
    this.setData({ scanning: true })
    wx.scanCode({
      onlyFromCamera: true,
      scanType: ['qrCode', 'barCode'],
      success: (res) => {
        const raw = String((res && res.result) || '').trim()
        const parsed = parsePickupCode(raw)
        const pickupCode = parsed.pickupCode
        const scannedMerchantId = String(parsed.merchantId || '').trim()
        if (!pickupCode) {
          this.setData({ scanning: false, scanResultText: '' })
          wx.showToast({ title: '未识别到核销码，请重试', icon: 'none' })
          return
        }
        const currentMerchantId = String(this.data.merchantId || '').trim()
        const nextMerchantId = scannedMerchantId || currentMerchantId
        this.setData({
          scanning: false,
          merchantId: nextMerchantId,
          pickupCode,
          scanResultText: pickupCode,
          currentOrder: null,
          queryAttempted: false,
          queryMessage: ''
        })
        wx.showToast({ title: '核销码识别成功', icon: 'success' })
        getApp().setMerchantId(nextMerchantId)
        this.onQueryTap()
      },
      fail: () => {
        this.setData({ scanning: false })
      }
    })
  },

  async onQueryTap() {
    if (this.data.querying) return

    // 避免输入框聚焦时首点只触发失焦，导致看起来“无响应”
    wx.hideKeyboard()

    if (!this.data.merchantId || !this.data.pickupCode) {
      wx.showToast({ title: '请输入商户ID和核销码', icon: 'none' })
      return
    }
    if (!/^\d{6}$/.test(this.data.pickupCode)) {
      wx.showToast({ title: '核销码需为6位数字', icon: 'none' })
      return
    }

    getApp().setMerchantId(this.data.merchantId)

    this.setData({
      querying: true,
      queryAttempted: true,
      queryMessage: '正在查询，请稍候...'
    })
    try {
      const res = await call('order', {
        action: 'getOrderByPickupCode',
        merchantId: this.data.merchantId,
        pickupCode: this.data.pickupCode
      }, { loading: true, loadingText: '查询中...', showError: false })

      if (res && res.code === 0) {
        const status = String(res.data.status || '')
        let queryMessage = '订单可核销，请点击下方“确认核销”完成操作'
        if (status === 'completed') queryMessage = '该订单已核销，无需重复操作'
        if (status === 'cancelled') queryMessage = '该订单已取消，不可核销'
        this.setData({
          currentOrder: {
            ...res.data,
            buyerMasked: String((res.data.buyer && res.data.buyer.openidMasked) || '-'),
            itemName: String(((res.data.items && res.data.items[0] && res.data.items[0].name) || '未知商品')),
            totalText: fenToYuan(res.data.totalAmount || 0),
            statusText: STATUS_TEXT_MAP[res.data.status] || res.data.status || '未知状态',
            statusClass: STATUS_CLASS_MAP[res.data.status] || 'status-default'
          },
          queryMessage
        })
        wx.showToast({ title: QUERY_SUCCESS_TOAST, icon: 'success' })
      } else {
        const message = (res && res.message) ? String(res.message) : '未查询到订单'
        this.setData({
          currentOrder: null,
          queryMessage: message
        })
        wx.showToast({ title: message, icon: 'none' })
      }
    } finally {
      this.setData({ querying: false })
    }
  },

  async onVerifyTap() {
    const order = this.data.currentOrder
    if (!order || this.data.verifying) return
    if (String(order.status || '') !== 'pending_pickup') {
      wx.showToast({ title: '当前订单状态不可核销', icon: 'none' })
      return
    }
    this.setData({
      verifyDialogVisible: true,
      verifyDialogMessage: `订单 ${order.orderNo} 是否确认核销？`
    })
  },

  onVerifyDialogConfirm() {
    this.setData({ verifyDialogVisible: false })
    this.performVerify()
  },

  onVerifyDialogCancel() {
    this.setData({ verifyDialogVisible: false })
  },

  onVerifyDialogClose(e) {
    const action = e.detail
    if (action !== 'confirm') {
      this.onVerifyDialogCancel()
    }
  },

  async performVerify() {
    const order = this.data.currentOrder
    if (!order || this.data.verifying) return
    if (String(order.status || '') !== 'pending_pickup') return
    this.setData({ verifying: true })
    try {
      const verifyRes = await call('order', {
        action: 'verifyPickup',
        orderId: order.orderId,
        pickupCode: order.pickupCode,
        merchantId: this.data.merchantId
      }, { loading: true, loadingText: '核销中...' })
      if (verifyRes && verifyRes.code === 0) {
        wx.showToast({ title: VERIFY_SUCCESS_TOAST, icon: 'success' })
        // 核销完成会影响工作台 KPI/列表统计，标记缓存失效
        markDirty('merchant:dashboard', { merchantId: String(this.data.merchantId || '').trim() })
        this.setData({
          currentOrder: {
            ...order,
            status: 'completed',
            statusText: '已完成',
            statusClass: STATUS_CLASS_MAP.completed
          },
          queryMessage: '核销完成'
        })
      }
    } finally {
      this.setData({ verifying: false })
    }
  },
  onCopyOrderNoTap() {
    const orderNo = String((this.data.currentOrder && this.data.currentOrder.orderNo) || '')
    if (!orderNo) {
      wx.showToast({ title: '暂无可复制订单号', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: orderNo,
      success: () => {
        wx.showToast({ title: '订单号已复制', icon: 'success' })
      }
    })
  }
})
