const { call } = require('../../../utils/request')
const { safeDecodeURIComponent } = require('../../../utils/safe-string')

Page({
  data: {
    serviceId: '',
    serviceName: '',
    ratingText: '0.0',
    reviewCountText: '0',
    list: [],
    page: 1,
    pageSize: 10,
    hasMore: false,
    loading: false,
    loadFailed: false,
    empty: false
  },

  onLoad(options) {
    const serviceId = String(options.serviceId || '').trim()
    const serviceName = safeDecodeURIComponent(String(options.serviceName || '').trim())
    if (!serviceId) {
      wx.showToast({ title: '服务参数缺失', icon: 'none' })
      return
    }
    this.setData({ serviceId, serviceName })
    this.loadList(true)
  },

  onShow() {
    this.loadList(true)
  },

  onPullDownRefresh() {
    this.loadList(true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) {
      this.loadList(false)
    }
  },

  async loadList(refresh) {
    if (this.data.loading) return
    const serviceId = this.data.serviceId
    if (!serviceId) return

    const page = refresh ? 1 : this.data.page
    this.setData({ loading: true, loadFailed: false })
    try {
      if (refresh) {
        const dr = await call('service', { action: 'getDetail', serviceId }, { showError: false })
        if (dr && dr.code === 0 && dr.data) {
          const d = dr.data
          const rg = Number(d.rating || 0)
          const ratingText =
            rg > 0 ? (rg >= 10 ? (rg / 10).toFixed(1) : rg.toFixed(1)) : '0.0'
          this.setData({
            serviceName: String(d.name || '').trim() || this.data.serviceName,
            ratingText
          })
        }
      }

      const res = await call(
        'review',
        { action: 'getServiceReviews', serviceId, page, pageSize: this.data.pageSize },
        { showError: false, logPerformance: false }
      )

      if (res && res.code === 0) {
        const data = res.data || {}
        const append = Array.isArray(data.list) ? data.list : []
        const merged = refresh ? append : this.data.list.concat(append)
        const total = Number(data.total || 0)
        this.setData({
          list: merged,
          page: page + 1,
          hasMore: !!data.hasMore,
          empty: merged.length === 0,
          loadFailed: false,
          reviewCountText: String(total)
        })
      } else {
        this.setData({
          loadFailed: true,
          empty: refresh && this.data.list.length === 0
        })
      }
    } catch (e) {
      this.setData({ loadFailed: true })
    } finally {
      this.setData({ loading: false })
    }
  },

  onRetryTap() {
    this.loadList(true)
  }
})
