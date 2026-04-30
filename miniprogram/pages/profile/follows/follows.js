const { call } = require('../../../utils/request')
const { getOpenid, ensureOpenidOrLogin } = require('../../../utils/app-session')

const DEFAULT_LOGO = 'https://dummyimage.com/120x120/e8ebf0/9aa3b2&text=店'

Page({
  data: {
    list: [],
    loading: true,
    empty: false,
    needLogin: false
  },

  onShow() {
    this.loadList()
  },

  onPullDownRefresh() {
    this.loadList().finally(() => {
      wx.stopPullDownRefresh()
    })
  },

  async loadList() {
    const app = getApp()
    await ensureOpenidOrLogin(app)
    if (!getOpenid(app)) {
      this.setData({
        loading: false,
        empty: true,
        needLogin: true,
        list: []
      })
      return
    }
    this.setData({ loading: true, needLogin: false })
    const res = await call(
      'merchant',
      { action: 'getMyFollowedMerchants', page: 1, pageSize: 50 },
      { showError: true, loading: false, logPerformance: false }
    )
    const raw = (res && res.code === 0 && res.data && res.data.list) || []
    const list = raw.map((row) => ({
      merchantId: String(row.merchantId || '').trim(),
      name: String(row.name || '店铺').trim() || '店铺',
      logo: String(row.logo || '').trim() || DEFAULT_LOGO,
      followerCount: Number(row.followerCount || 0)
    }))
    this.setData({
      loading: false,
      empty: list.length === 0,
      list
    })
  },

  onItemTap(e) {
    const id = String(e.currentTarget.dataset.id || '').trim()
    if (!id) return
    const name = encodeURIComponent(String(e.currentTarget.dataset.name || '店铺'))
    wx.navigateTo({
      url: `/pages/shop/detail/detail?merchantId=${encodeURIComponent(id)}&merchantName=${name}`
    })
  },

  onGoLoginTap() {
    wx.navigateTo({ url: '/pages/auth/login/login' })
  }
})
