const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')
const { refreshMerchantMessageBadge } = require('../../../utils/merchant-message-badge')
const { resolveMerchantId, getMerchantId, getUserProfilePreferMemory } = require('../../../utils/app-session')

Page({
  data: {
    merchantId: '',
    /** 底部「消息」未读角标 */
    merchantMessageBadge: 0,
    navigating: false,
    loggingOut: false,
    shopName: '',
    shopLogo: '',
    userNickName: '',
    userAvatarUrl: '',
    menus: [
      { name: '商户工作台', path: '/pages/merchant/dashboard/dashboard' },
      { name: '财务中心', path: '/pages/merchant/finance/finance' },
      { name: '评价管理', path: '/pages/merchant/reviews/reviews' },
      { name: '买家消息', path: '/pages/merchant/buyer-messages/buyer-messages' },
      { name: '商品管理', path: '/pages/merchant/products/products' },
      { name: '店铺设置', path: '/pages/merchant/shop-settings/shop-settings' },
      { name: '商户订单管理', path: '/pages/merchant/order/order' },
      { name: '商户预约管理', path: '/pages/merchant/order/order', query: 'kind=service' },
      { name: '商户订单核销', path: '/pages/merchant/verify-order/verify-order' },
      { name: '经营与履约说明', path: '/pages/merchant/guide/guide' },
      { name: '联系客服', path: '/pages/support/contact/contact' }
    ]
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    this.setData({ merchantId })
    this.syncUserView()
    this.loadShop()
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    refreshMerchantMessageBadge(this).catch(() => {})
    if (this.data.navigating) {
      this.setData({ navigating: false })
    }
    this.syncUserView()
    const nextId = getMerchantId(getApp())
    if (nextId && nextId !== this.data.merchantId) {
      this.setData({ merchantId: nextId })
      this.loadShop()
    }
  },

  syncUserView() {
    const app = getApp()
    const p = getUserProfilePreferMemory(app)
    const nick = String((p && p.nickName) || '').trim()
    const avatar = String((p && p.avatarUrl) || '').trim()
    this.setData({
      userNickName: nick || '微信用户',
      userAvatarUrl: avatar || 'https://dummyimage.com/120x120/e8ecf1/8899aa&text=用户'
    })
  },

  async loadShop() {
    const mid = this.data.merchantId
    if (!mid) return
    const res = await call('merchant', { action: 'getById', merchantId: mid }, { showError: false })
    if (res && res.code === 0 && res.data) {
      const name = String(res.data.name || '').trim()
      const logo = String(res.data.logo || '').trim()
      this.setData({
        shopName: name || '我的店铺',
        shopLogo: logo
      })
    }
  },

  onManageShopTap() {
    const mid = this.data.merchantId
    if (!mid) return
    // 与 dashboard 一致：进入「店铺设置」（头像/名称/简介/公告/封面），非「商户ID设置」
    wx.navigateTo({
      url: `/pages/merchant/shop-settings/shop-settings?merchantId=${encodeURIComponent(mid)}`
    })
  },

  onEnterUserHomeTap() {
    getApp().setRole('user')
    wx.switchTab({ url: '/pages/index/index' })
  },

  onMenuTap(e) {
    if (this.data.navigating) return
    const path = e.currentTarget.dataset.path || ''
    if (!path) return
    const merchantId = this.data.merchantId
    const extraQuery = String(e.currentTarget.dataset.query || '').trim()
    if (path.indexOf('/pages/merchant/') === 0) {
      this.setData({ navigating: true })
      let url = `${path}?merchantId=${encodeURIComponent(merchantId)}`
      if (extraQuery) url += `&${extraQuery}`
      wx.navigateTo({
        url,
        fail: () => this.setData({ navigating: false })
      })
      return
    }
    this.setData({ navigating: true })
    wx.navigateTo({
      url: path,
      fail: () => this.setData({ navigating: false })
    })
  },

  async onLogoutTap() {
    if (this.data.loggingOut) return
    this.setData({ loggingOut: true })
    try {
      await getApp().logout()
      wx.reLaunch({ url: '/pages/auth/login/login' })
    } finally {
      this.setData({ loggingOut: false })
    }
  }
})
