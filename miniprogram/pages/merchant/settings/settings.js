const { guardRole } = require('../../../utils/role-guard')
const { DEMO_MERCHANT_ID } = require('../../../utils/constants')
const { resolveMerchantId, getMerchantId, getShops } = require('../../../utils/app-session')

Page({
  data: {
    merchantId: '',
    saving: false,
    shops: [],
    shopIndex: 0,
    hasMultipleShops: false
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    this.setData({ merchantId })
    this.loadShops()
  },

  async loadShops() {
    const app = getApp()
    const cached = getShops(app)
    if (Array.isArray(cached) && cached.length > 0) {
      const cur = String(this.data.merchantId || getMerchantId(app)).trim()
      let shopIndex = 0
      const idx = cached.findIndex((s) => String(s.merchantId || '') === cur)
      if (idx >= 0) shopIndex = idx
      const nextId = String(cached[shopIndex].merchantId || '').trim() || cur
      this.setData({
        shops: cached,
        shopIndex,
        hasMultipleShops: cached.length > 1,
        merchantId: nextId || this.data.merchantId
      })
      return
    }
    const { call } = require('../../../utils/request')
    const res = await call('merchant', { action: 'getMyMerchantAccess' }, { showError: false })
    const shops = (res && res.data && res.data.shops) || []
    if (res && res.code === 0 && Array.isArray(shops)) {
      app.setShopsFromAuth(shops)
    }
    const cur = String(this.data.merchantId || getMerchantId(app)).trim()
    let shopIndex = 0
    if (shops.length && cur) {
      const idx = shops.findIndex((s) => String(s.merchantId || '') === cur)
      if (idx >= 0) shopIndex = idx
    }
    const nextId = shops.length ? String(shops[shopIndex].merchantId || '').trim() : cur
    this.setData({
      shops,
      shopIndex,
      hasMultipleShops: shops.length > 1,
      merchantId: nextId || this.data.merchantId
    })
  },

  onShopPick(e) {
    const idx = Number(e.detail.value || 0)
    const shops = this.data.shops || []
    const row = shops[idx]
    if (!row) return
    const merchantId = String(row.merchantId || '').trim()
    this.setData({ shopIndex: idx, merchantId })
  },

  onMerchantIdInput(e) {
    this.setData({ merchantId: String(e.detail.value || '').trim() })
  },

  onMerchantIdConfirm() {
    this.onSaveTap()
  },

  onFillDemoTap() {
    this.setData({ merchantId: DEMO_MERCHANT_ID })
  },

  onSaveTap() {
    if (this.data.saving) return
    wx.hideKeyboard()
    const merchantId = String(this.data.merchantId || '').trim()
    if (!merchantId) {
      wx.showToast({ title: '请输入商户ID', icon: 'none' })
      return
    }

    this.setData({ saving: true })
    try {
      getApp().setMerchantId(merchantId)
      wx.showToast({ title: '商户ID已保存', icon: 'success' })
      setTimeout(() => {
        wx.navigateBack({ delta: 1 })
      }, 220)
    } finally {
      this.setData({ saving: false })
    }
  }
})
