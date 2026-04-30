const { call } = require('../../../utils/request')

Page({
  data: {
    bizType: '',
    targetId: '',
    /** 商品评价时传入，与云函数按商品维度统计可评条数一致 */
    productId: '',
    rating: 5,
    content: '',
    tempImages: [],
    submitting: false,
    /** 云函数返回：购买/预约快照与剩余可评次数 */
    contextLoaded: false,
    purchaseLine: '',
    remainingText: '',
    canSubmitContext: true
  },

  onLoad(options) {
    const bizType = String(options.bizType || '')
    const targetId = String(options.id || '')
    if (!bizType || !targetId) {
      wx.showToast({ title: '参数错误', icon: 'none' })
      setTimeout(() => wx.navigateBack(), 1500)
      return
    }
    const productId = String(options.productId || '')
    this.setData({ bizType, targetId, productId })
    this.loadReviewContext(bizType, targetId, productId)
  },

  /** 拉取订单/预约快照，仅已购买且未完成全部评价时可提交 */
  async loadReviewContext(bizType, targetId, productId) {
    const payload = { action: 'getReviewSubmitContext', bizType, id: targetId }
    if (bizType === 'order' && productId) payload.productId = productId
    const res = await call(
      'review',
      payload,
      { showError: false, logPerformance: false }
    )
    if (!(res && res.code === 0 && res.data)) {
      this.setData({ contextLoaded: true })
      return
    }
    const d = res.data
    const ps = d.purchaseSnapshot || {}
    let purchaseLine = ''
    if (bizType === 'order') {
      const q = Math.max(1, Number(ps.quantity || 1))
      const spec = String(ps.specText || '').trim()
      purchaseLine = spec
        ? `本次评价商品：${spec}${q > 1 ? ` ×${q}件` : ''}`
        : `本次评价商品：${String(ps.productName || '')}${q > 1 ? ` ×${q}件` : ''}`
    } else {
      const parts = [String(ps.serviceName || '').trim(), String(ps.bookingDate || '').trim()]
      if (String(ps.bookingSlotText || '').trim()) parts.push(String(ps.bookingSlotText).trim())
      purchaseLine = `本次评价服务：${parts.filter(Boolean).join(' · ')}`
    }
    const rem = Number(d.remaining || 0)
    const quota = Number(d.quota || 1)
    const remainingText =
      rem > 0 ? `还可评价 ${rem}/${quota} 次（按购买次数）` : ''
    this.setData({
      contextLoaded: true,
      purchaseLine,
      remainingText,
      canSubmitContext: d.canSubmit !== false
    })
    if (d.canSubmit === false) {
      wx.showToast({ title: '可评价次数已用完', icon: 'none' })
    }
  },

  onStarTap(e) {
    const r = Number(e.currentTarget.dataset.rating || 0)
    if (r < 1 || r > 5) return
    this.setData({ rating: r })
  },

  onContentInput(e) {
    this.setData({ content: String(e.detail.value || '') })
  },

  onChooseImage() {
    const remain = 3 - this.data.tempImages.length
    if (remain <= 0) return
    wx.chooseImage({
      count: remain,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const files = (res.tempFilePaths || []).filter(Boolean)
        this.setData({
          tempImages: (this.data.tempImages || []).concat(files).slice(0, 3)
        })
      }
    })
  },

  onRemoveImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (Number.isNaN(index)) return
    const arr = (this.data.tempImages || []).slice()
    arr.splice(index, 1)
    this.setData({ tempImages: arr })
  },

  async uploadImages(paths) {
    const list = paths || []
    if (!list.length || !wx.cloud || !wx.cloud.uploadFile) return []
    const fileIds = []
    for (let i = 0; i < list.length; i++) {
      const filePath = list[i]
      const ext = (filePath.split('.').pop() || 'jpg').split('?')[0]
      const cloudPath = `reviews/${Date.now()}_${i}.${ext}`
      const up = await wx.cloud.uploadFile({ cloudPath, filePath }).catch(() => null)
      if (up && up.fileID) fileIds.push(up.fileID)
    }
    return fileIds
  },

  async onSubmit() {
    if (this.data.submitting) return
    if (this.data.contextLoaded && this.data.canSubmitContext === false) {
      wx.showToast({ title: '可评价次数已用完', icon: 'none' })
      return
    }
    const { bizType, targetId, rating, content, tempImages } = this.data
    const text = String(content || '').trim()
    if (text.length < 5) {
      wx.showToast({ title: '请至少填写 5 个字', icon: 'none' })
      return
    }
    this.setData({ submitting: true })
    try {
      const images = await this.uploadImages(tempImages)
      const payload =
        bizType === 'order'
          ? { action: 'submitReview', bizType: 'order', orderId: targetId, rating, content: text, images }
          : { action: 'submitReview', bizType: 'booking', bookingId: targetId, rating, content: text, images }
      if (bizType === 'order') {
        const pid = String(this.data.productId || '').trim()
        if (pid) payload.productId = pid
      }

      const res = await call('review', payload, { loading: true, loadingText: '提交中...' })
      if (res && res.code === 0) {
        wx.showToast({ title: '感谢评价', icon: 'success' })
        setTimeout(() => wx.navigateBack(), 1500)
        return
      }
      wx.showToast({ title: (res && res.message) || '提交失败', icon: 'none' })
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '提交失败', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  }
})
