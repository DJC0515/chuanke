/**
 * 商户端底部导航：数据 / 商品 / 订单 / 消息 / 我的（与全局 tabBar 独立，避免与 C 端首页冲突）
 */
Component({
  properties: {
    active: {
      type: String,
      value: 'data'
    },
    merchantId: {
      type: String,
      value: ''
    },
    /** 消息 Tab 未读数（>0 显示红点角标） */
    messageBadge: {
      type: Number,
      value: 0
    }
  },

  methods: {
    onTabTap(e) {
      const tab = String(e.currentTarget.dataset.tab || '')
      const mid = String(this.properties.merchantId || '').trim()
      if (!tab || !mid) return
      if (tab === this.properties.active) return
      const map = {
        data: '/pages/merchant/dashboard/dashboard',
        product: '/pages/merchant/products/products',
        order: '/pages/merchant/order/order',
        messages: '/pages/merchant/buyer-messages/buyer-messages',
        mine: '/pages/merchant/mine/mine'
      }
      const path = map[tab]
      if (!path) return
      wx.reLaunch({
        url: `${path}?merchantId=${encodeURIComponent(mid)}`
      })
    }
  }
})
