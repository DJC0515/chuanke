const { call } = require('../../../utils/request')

Page({
  data: {
    serviceHours: '周一至周日 09:00-21:00',
    supportWechat: '待管理员配置',
    supportEmail: '待管理员配置',
    loadingConfig: false
  },

  onLoad() {
    this.loadContactConfig()
  },

  onPullDownRefresh() {
    this.loadContactConfig().finally(() => wx.stopPullDownRefresh())
  },

  async loadContactConfig() {
    if (this.data.loadingConfig) return
    this.setData({ loadingConfig: true })
    try {
      const res = await call('system', { action: 'getContactConfig' }, { showError: false })
      if (res && res.code === 0 && res.data) {
        this.setData({
          serviceHours: String(res.data.serviceHours || this.data.serviceHours),
          supportWechat: String(res.data.supportWechat || this.data.supportWechat),
          supportEmail: String(res.data.supportEmail || this.data.supportEmail)
        })
      }
    } finally {
      this.setData({ loadingConfig: false })
    }
  },

  onCopyWechatTap() {
    wx.setClipboardData({
      data: this.data.supportWechat,
      success: () => {
        wx.showToast({ title: '客服微信号已复制', icon: 'success' })
      }
    })
  },

  onCopyEmailTap() {
    wx.setClipboardData({
      data: this.data.supportEmail,
      success: () => {
        wx.showToast({ title: '客服邮箱已复制', icon: 'success' })
      }
    })
  }
})
