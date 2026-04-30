const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')
const { syncMessageTabBadge } = require('../../../utils/message-badge')
const { refreshMerchantMessageBadge } = require('../../../utils/merchant-message-badge')
const { resolveMerchantId, getMerchantId } = require('../../../utils/app-session')

Page({
  data: {
    merchantId: '',
    list: [],
    loading: false,
    navigating: false,
    merchantMessageBadge: 0
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    this.setData({ merchantId })
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    syncMessageTabBadge().catch(() => {})
    refreshMerchantMessageBadge(this).catch(() => {})
    if (this.data.navigating) {
      this.setData({ navigating: false })
    }
    const nextId = getMerchantId(getApp())
    if (nextId && nextId !== this.data.merchantId) {
      this.setData({ merchantId: nextId })
    }
    this.loadList()
  },

  onPullDownRefresh() {
    this.loadList().finally(() => {
      wx.stopPullDownRefresh()
    })
  },

  async loadList() {
    const merchantId = this.data.merchantId
    if (!merchantId) {
      this.setData({ list: [] })
      return
    }
    this.setData({ loading: true })
    const res = await call(
      'im',
      { action: 'listMerchantConversations', merchantId },
      { loading: false, showError: true }
    )
    this.setData({ loading: false })
    const list = res && res.code === 0 && res.data && Array.isArray(res.data.list) ? res.data.list : []
    this.setData({ list })
  },

  onConversationTap(e) {
    if (this.data.navigating) return
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    const merchantId = this.data.merchantId
    const shopName = String(e.currentTarget.dataset.shopName || '').trim()
    this.setData({ navigating: true })
    let url = `/pages/message/chat/chat?conversationId=${encodeURIComponent(id)}&merchantId=${encodeURIComponent(merchantId)}`
    if (shopName) url += `&merchantName=${encodeURIComponent(shopName)}`
    wx.navigateTo({
      url,
      fail: () => this.setData({ navigating: false })
    })
  }
})
