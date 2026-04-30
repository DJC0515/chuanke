const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')

const LAST_SAVED_KEY = 'adminPayConfigLastSavedAt'

function normalizeField(value, fallback = '') {
  const text = String(value || '').trim()
  return text || fallback
}

Page({
  data: {
    loading: false,
    saving: false,
    lastSavedText: '',
    payModeIndex: 0,
    applyStatusIndex: 0,
    settlementModeIndex: 0,
    subMerchantSourceIndex: 0,
    payModeOptions: [
      { value: 'mock', label: '模拟模式' },
      { value: 'live', label: '正式模式' }
    ],
    applyStatusOptions: [
      { value: 'applying', label: '申请中' },
      { value: 'approved', label: '已通过' },
      { value: 'rejected', label: '已驳回' },
      { value: 'unknown', label: '未知' }
    ],
    settlementModeOptions: [
      { value: 'manual_withdraw', label: '商户申请提现' },
      { value: 'manual_transfer', label: '后台人工转账' },
      { value: 'auto_profit_sharing', label: '后续接自动分账' }
    ],
    subMerchantSourceOptions: [
      { value: 'merchant_field', label: '店铺字段' },
      { value: 'relation_field', label: '关系表字段' },
      { value: 'system_default', label: '系统默认值' }
    ],
    readinessText: '',
    missingItemsText: '',
    form: {
      appId: '',
      serviceProviderMchId: '',
      merchantSerialNo: '',
      notifyUrl: '',
      apiV3Key: '',
      apiClientCertPath: '',
      apiClientKeyPath: '',
      platformCertPath: '',
      onboardingNote: '',
      subMerchantFieldName: 'wechatSubMchId',
      refundEnabled: false,
      profitSharingEnabled: false,
      transferEnabled: false
    }
  },

  onLoad() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.restoreLastSavedText()
    this.loadConfig()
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

  restoreLastSavedText() {
    const ts = Number(wx.getStorageSync(LAST_SAVED_KEY) || 0)
    if (!Number.isFinite(ts) || ts <= 0) return
    this.setData({ lastSavedText: this.formatTime(ts) })
  },

  onPullDownRefresh() {
    this.loadConfig().finally(() => wx.stopPullDownRefresh())
  },

  getOptionIndex(list, value) {
    const idx = (list || []).findIndex((item) => item.value === value)
    return idx >= 0 ? idx : 0
  },

  applyReadiness(readiness) {
    const missing = Array.isArray(readiness && readiness.missingItems) ? readiness.missingItems : []
    this.setData({
      readinessText: readiness && readiness.readyForJsapi ? '已具备 JSAPI 接入条件' : '当前仍为接入准备中',
      missingItemsText: missing.length ? missing.join('、') : '无'
    })
  },

  async loadConfig() {
    if (this.data.loading) return
    this.setData({ loading: true })
    try {
      const res = await call('system', { action: 'getPayConfig' }, { showError: true, loading: true, loadingText: '加载配置中...' })
      if (!(res && res.code === 0 && res.data)) return
      const data = res.data || {}
      this.setData({
        payModeIndex: this.getOptionIndex(this.data.payModeOptions, data.payMode),
        applyStatusIndex: this.getOptionIndex(this.data.applyStatusOptions, data.merchantApplyStatus),
        settlementModeIndex: this.getOptionIndex(this.data.settlementModeOptions, data.defaultSettlementMode),
        subMerchantSourceIndex: this.getOptionIndex(this.data.subMerchantSourceOptions, data.subMerchantIdSource),
        form: {
          appId: normalizeField(data.appId),
          serviceProviderMchId: normalizeField(data.serviceProviderMchId),
          merchantSerialNo: normalizeField(data.merchantSerialNo),
          notifyUrl: normalizeField(data.notifyUrl),
          apiV3Key: normalizeField(data.apiV3Key),
          apiClientCertPath: normalizeField(data.apiClientCertPath),
          apiClientKeyPath: normalizeField(data.apiClientKeyPath),
          platformCertPath: normalizeField(data.platformCertPath),
          onboardingNote: normalizeField(data.onboardingNote),
          subMerchantFieldName: normalizeField(data.subMerchantFieldName, 'wechatSubMchId'),
          refundEnabled: data.refundEnabled === true,
          profitSharingEnabled: data.profitSharingEnabled === true,
          transferEnabled: data.transferEnabled === true
        }
      })
      this.applyReadiness(data.readiness || {})
    } finally {
      this.setData({ loading: false })
    }
  },

  onFieldInput(e) {
    const key = String(e.currentTarget.dataset.key || '')
    if (!key) return
    this.setData({ [`form.${key}`]: String(e.detail.value || '') })
  },

  onBooleanChange(e) {
    const key = String(e.currentTarget.dataset.key || '')
    if (!key) return
    this.setData({ [`form.${key}`]: !!e.detail.value })
  },

  onModeChange(e) {
    this.setData({ payModeIndex: Number(e.detail.value || 0) })
  },

  onApplyStatusChange(e) {
    this.setData({ applyStatusIndex: Number(e.detail.value || 0) })
  },

  onSettlementModeChange(e) {
    this.setData({ settlementModeIndex: Number(e.detail.value || 0) })
  },

  onSubMerchantSourceChange(e) {
    this.setData({ subMerchantSourceIndex: Number(e.detail.value || 0) })
  },

  async onSaveTap() {
    if (this.data.saving) return
    this.setData({ saving: true })
    try {
      const res = await call('system', {
        action: 'setPayConfig',
        payMode: this.data.payModeOptions[this.data.payModeIndex].value,
        merchantApplyStatus: this.data.applyStatusOptions[this.data.applyStatusIndex].value,
        defaultSettlementMode: this.data.settlementModeOptions[this.data.settlementModeIndex].value,
        subMerchantIdSource: this.data.subMerchantSourceOptions[this.data.subMerchantSourceIndex].value,
        ...this.data.form
      }, { showError: true, loading: true, loadingText: '保存配置中...' })
      if (!(res && res.code === 0 && res.data)) return
      this.applyReadiness(res.data.readiness || {})
      const now = Date.now()
      wx.setStorageSync(LAST_SAVED_KEY, now)
      this.setData({ lastSavedText: this.formatTime(now) })
      wx.showToast({ title: '支付设置已保存', icon: 'success' })
    } finally {
      this.setData({ saving: false })
    }
  }
})
