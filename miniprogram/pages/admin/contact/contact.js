const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')
const LAST_SAVED_KEY = 'adminContactLastSavedAt'

function normalizeField(value, fallback) {
  const text = String(value || '').trim()
  return text || fallback
}

Page({
  data: {
    loading: false,
    saving: false,
    lastSavedText: '',
    form: {
      serviceHours: '周一至周日 09:00-21:00',
      supportWechat: '待管理员配置',
      supportEmail: '待管理员配置'
    }
  },

  onLoad() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.restoreLastSavedText()
    this.loadConfig()
  },

  restoreLastSavedText() {
    const ts = Number(wx.getStorageSync(LAST_SAVED_KEY) || 0)
    if (!Number.isFinite(ts) || ts <= 0) return
    this.setData({ lastSavedText: this.formatTime(ts) })
  },

  formatTime(ts) {
    const d = new Date(ts)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    const ss = String(d.getSeconds()).padStart(2, '0')
    return `${y}-${m}-${day} ${hh}:${mm}:${ss}`
  },

  onPullDownRefresh() {
    this.loadConfig().finally(() => wx.stopPullDownRefresh())
  },

  async loadConfig() {
    if (this.data.loading) return
    this.setData({ loading: true })
    try {
      const res = await call('system', { action: 'getContactConfig' }, { showError: true, loading: true, loadingText: '加载配置中...' })
      if (!(res && res.code === 0 && res.data)) return
      this.setData({
        form: {
          serviceHours: normalizeField(res.data.serviceHours, '周一至周日 09:00-21:00'),
          supportWechat: normalizeField(res.data.supportWechat, '待管理员配置'),
          supportEmail: normalizeField(res.data.supportEmail, '待管理员配置')
        }
      })
    } finally {
      this.setData({ loading: false })
    }
  },

  onServiceHoursInput(e) {
    this.setData({ 'form.serviceHours': String(e.detail.value || '') })
  },

  onSupportWechatInput(e) {
    this.setData({ 'form.supportWechat': String(e.detail.value || '') })
  },

  onSupportEmailInput(e) {
    this.setData({ 'form.supportEmail': String(e.detail.value || '') })
  },

  onReloadTap() {
    wx.hideKeyboard()
    this.loadConfig()
  },

  async onSaveTap() {
    if (this.data.saving) return
    wx.hideKeyboard()
    const serviceHours = normalizeField(this.data.form.serviceHours, '周一至周日 09:00-21:00')
    const supportWechat = normalizeField(this.data.form.supportWechat, '待管理员配置')
    const supportEmail = normalizeField(this.data.form.supportEmail, '待管理员配置')
    this.setData({ saving: true })
    try {
      const res = await call('system', {
        action: 'setContactConfig',
        serviceHours,
        supportWechat,
        supportEmail
      }, { showError: true, loading: true, loadingText: '保存配置中...' })
      if (!(res && res.code === 0)) return
      this.setData({
        form: { serviceHours, supportWechat, supportEmail }
      })
      const now = Date.now()
      wx.setStorageSync(LAST_SAVED_KEY, now)
      this.setData({ lastSavedText: this.formatTime(now) })
      wx.showToast({ title: '客服信息已保存', icon: 'success' })
    } finally {
      this.setData({ saving: false })
    }
  }
})
