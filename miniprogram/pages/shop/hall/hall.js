const { call } = require('../../../utils/request')
const PageCache = require('../../../utils/page-cache')

// 与首页、云函数 listForHome 缺省头像一致
const DEFAULT_HOME_SHOP_AVATAR = 'https://dummyimage.com/200x200/e8ecf1/8899aa&text=%E5%BA%97'
const SHOP_HALL_CACHE_KEY = PageCache.buildKey('shop:hall:list', { v: 1, pageSize: 50 })

Page({
  data: {
    list: [],
    loading: true
  },

  onLoad() {
    this.loadList()
  },

  onShow() {
    // 返回本页时优先用缓存，避免重复拉取导致卡顿
    const cached = PageCache.get(SHOP_HALL_CACHE_KEY)
    if (cached && Array.isArray(cached.list) && cached.list.length > 0) {
      this.setData({ list: cached.list, loading: false })
    }
  },

  onPullDownRefresh() {
    this.loadList().finally(() => wx.stopPullDownRefresh())
  },

  async loadList() {
    // 已有列表时下拉刷新不再整页「加载中」，避免闪屏
    const silent = (this.data.list || []).length > 0
    if (!silent) this.setData({ loading: true })
    const res = await call('merchant', { action: 'listForHome', pageSize: 50 }, { showError: false })
    const rows = res && res.data && res.data.list
    if (res && res.code === 0 && Array.isArray(rows)) {
      const list = rows.map((row) => ({
        merchantId: String(row.merchantId || ''),
        name: String(row.name || '').trim() || '店铺',
        avatar: String(row.logo || '').trim() || DEFAULT_HOME_SHOP_AVATAR,
        isCertified: row.isCertified === true
      }))
      this.setData({ list, loading: false })
      PageCache.set(SHOP_HALL_CACHE_KEY, { list })
    } else {
      this.setData({ loading: false })
    }
  },

  onShopTap(e) {
    const merchantId = String(e.currentTarget.dataset.merchantId || '')
    const name = String(e.currentTarget.dataset.name || '店铺')
    if (!merchantId) return
    wx.navigateTo({
      url: `/pages/shop/detail/detail?merchantId=${encodeURIComponent(merchantId)}&merchantName=${encodeURIComponent(name)}`
    })
  }
})
