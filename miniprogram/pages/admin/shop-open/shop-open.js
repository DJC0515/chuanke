const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')

function buildClientRequestId() {
  return `adm_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

Page({
  data: {
    form: {
      name: '',
      description: '',
      pickupPoint: '',
      contactPhone: '',
      contactWechat: '',
      businessScopeText: '',
      ownerOpenid: '',
      ownerUserDocId: ''
    },
    submitting: false,
    loading: false,
    list: [],
    page: 1,
    pageSize: 15,
    hasMore: false,
    statusPickerIndex: 0,
    statusLabels: [
      { value: 'all', label: '全部状态' },
      { value: 'approved', label: '营业中' },
      { value: 'suspended', label: '已停用' }
    ],
    suspendingId: '',
    resumingId: ''
  },

  onShow() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.loadList(true)
  },

  onPullDownRefresh() {
    this.loadList(true).finally(() => wx.stopPullDownRefresh())
  },

  onFieldInput(e) {
    const key = e.currentTarget.dataset.key
    const value = e.detail.value
    if (!key) return
    this.setData({ [`form.${key}`]: value })
  },

  onStatusFilterChange(e) {
    const idx = Number(e.detail.value || 0)
    this.setData({ statusPickerIndex: idx })
    this.loadList(true)
  },

  async loadList(refresh) {
    if (this.data.loading) return
    const page = refresh ? 1 : this.data.page
    const statusFilter = this.data.statusLabels[this.data.statusPickerIndex].value
    this.setData({ loading: true })
    try {
      const res = await call(
        'merchant',
        {
          action: 'adminListShops',
          page,
          pageSize: this.data.pageSize,
          statusFilter
        },
        { showError: true }
      )
      if (!res || res.code !== 0) return
      const data = res.data || {}
      const list = data.list || []
      this.setData({
        list,
        page: data.page || page,
        hasMore: Boolean(data.hasMore)
      })
    } finally {
      this.setData({ loading: false })
    }
  },

  async onSubmit() {
    if (this.data.submitting) return
    const f = this.data.form
    const name = String(f.name || '').trim()
    if (!name) {
      wx.showToast({ title: '请填写店铺名称', icon: 'none' })
      return
    }
    const oo = String(f.ownerOpenid || '').trim()
    const uid = String(f.ownerUserDocId || '').trim()
    if (!oo && !uid) {
      wx.showToast({ title: '请填写店主 openid 或 users._id 其一', icon: 'none' })
      return
    }

    wx.showModal({
      title: '确认开通',
      content: '确认线下审核已完成，并将为该店主绑定新店铺？',
      success: async (r) => {
        if (!r.confirm) return
        this.setData({ submitting: true })
        try {
          const res = await call(
            'merchant',
            {
              action: 'adminCreateAndOpenShop',
              clientRequestId: buildClientRequestId(),
              name,
              description: String(f.description || '').trim(),
              pickupPoint: String(f.pickupPoint || '').trim(),
              contactPhone: String(f.contactPhone || '').trim(),
              contactWechat: String(f.contactWechat || '').trim(),
              businessScope: String(f.businessScopeText || '').trim(),
              ownerOpenid: oo,
              ownerUserDocId: uid
            },
            { showError: true, loading: true, loadingText: '提交中...' }
          )
          if (!res || res.code !== 0) return
          const payload = res.data || {}
          const mid = payload.merchantId
          if (payload.duplicate) {
            wx.showToast({ title: '重复请求已忽略', icon: 'none' })
          } else {
            wx.showModal({
              title: '开通成功',
              content: mid ? `店铺 ID：${mid}` : '已创建',
              showCancel: false
            })
          }
          this.setData({
            form: {
              name: '',
              description: '',
              pickupPoint: '',
              contactPhone: '',
              contactWechat: '',
              businessScopeText: '',
              ownerOpenid: '',
              ownerUserDocId: ''
            }
          })
          await this.loadList(true)
        } finally {
          this.setData({ submitting: false })
        }
      }
    })
  },

  onSuspendTap(e) {
    const merchantId = String(e.currentTarget.dataset.id || '')
    const name = String(e.currentTarget.dataset.name || '')
    if (!merchantId) return
    wx.showModal({
      title: '停用店铺',
      content: `停用「${name}」后首页将不再展示，店主将无法按「已审核」店铺经营。确认？`,
      confirmColor: '#c45c4a',
      success: async (r) => {
        if (!r.confirm) return
        this.setData({ suspendingId: merchantId })
        try {
          const res = await call('merchant', { action: 'adminSuspendShop', merchantId }, { showError: true })
          if (!res || res.code !== 0) return
          wx.showToast({ title: '已停用', icon: 'success' })
          await this.loadList(true)
        } finally {
          this.setData({ suspendingId: '' })
        }
      }
    })
  },

  onResumeTap(e) {
    const merchantId = String(e.currentTarget.dataset.id || '')
    const name = String(e.currentTarget.dataset.name || '')
    if (!merchantId) return
    wx.showModal({
      title: '恢复营业',
      content: `确认恢复「${name}」营业状态？恢复后该店会重新出现在首页与商户店铺列表中。`,
      success: async (r) => {
        if (!r.confirm) return
        this.setData({ resumingId: merchantId })
        try {
          const res = await call('merchant', { action: 'adminResumeShop', merchantId }, { showError: true })
          if (!res || res.code !== 0) return
          wx.showToast({ title: '已恢复', icon: 'success' })
          await this.loadList(true)
        } finally {
          this.setData({ resumingId: '' })
        }
      }
    })
  },

  onCopyMerchantIdTap(e) {
    const merchantId = String(e.currentTarget.dataset.id || '').trim()
    if (!merchantId) {
      wx.showToast({ title: '店铺ID为空', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: merchantId,
      success: () => {
        wx.showToast({ title: '店铺ID已复制', icon: 'success' })
      },
      fail: () => {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' })
      }
    })
  }
})
