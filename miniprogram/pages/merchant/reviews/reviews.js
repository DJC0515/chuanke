const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')
const { resolveMerchantId, getMerchantId } = require('../../../utils/app-session')

Page({
  data: {
    merchantId: '',
    list: [],
    page: 1,
    pageSize: 10,
    hasMore: false,
    loading: false,
    loadFailed: false,
    empty: false,
    replyVisible: false,
    replyDraft: '',
    replyTargetId: '',
    replyBusy: false
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    this.setData({ merchantId })
    this.loadList(true)
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const nextId = getMerchantId(getApp())
    if (nextId && nextId !== this.data.merchantId) {
      this.setData({ merchantId: nextId })
    }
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
    const merchantId = String(this.data.merchantId || '').trim()
    if (!merchantId) return

    const page = refresh ? 1 : this.data.page
    this.setData({ loading: true, loadFailed: false })
    try {
      const res = await call(
        'review',
        {
          action: 'merchantListReviews',
          merchantId,
          page,
          pageSize: this.data.pageSize
        },
        { showError: true, logPerformance: false }
      )
      if (res && res.code === 0 && res.data) {
        const append = Array.isArray(res.data.list) ? res.data.list : []
        const merged = refresh ? append : this.data.list.concat(append)
        this.setData({
          list: merged,
          page: res.data.hasMore ? page + 1 : page,
          hasMore: !!res.data.hasMore,
          empty: merged.length === 0,
          loadFailed: false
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
  },

  noop() {},

  onOpenReplyTap(e) {
    const id = String(e.currentTarget.dataset.id || '').trim()
    if (!id) return
    this.setData({
      replyVisible: true,
      replyTargetId: id,
      replyDraft: ''
    })
  },

  onCloseReplyTap() {
    if (this.data.replyBusy) return
    this.setData({ replyVisible: false, replyTargetId: '', replyDraft: '' })
  },

  onReplyInput(e) {
    this.setData({ replyDraft: String(e.detail.value || '') })
  },

  async onConfirmReplyTap() {
    const id = String(this.data.replyTargetId || '').trim()
    const reply = String(this.data.replyDraft || '').trim()
    if (!id) return
    if (reply.length < 1) {
      wx.showToast({ title: '请填写回复内容', icon: 'none' })
      return
    }
    if (this.data.replyBusy) return
    this.setData({ replyBusy: true })
    try {
      const res = await call(
        'review',
        { action: 'merchantReplyReview', reviewId: id, reply },
        {
          loading: true,
          loadingText: '提交中...'
        }
      )
      if (res && res.code === 0) {
        wx.showToast({ title: '已回复', icon: 'success' })
        this.setData({ replyVisible: false, replyTargetId: '', replyDraft: '' })
        this.loadList(true)
      }
    } finally {
      this.setData({ replyBusy: false })
    }
  },

  onPreviewImageTap(e) {
    const urls = e.currentTarget.dataset.urls
    const current = e.currentTarget.dataset.current
    if (!urls || !urls.length) return
    wx.previewImage({ current, urls })
  }
})
