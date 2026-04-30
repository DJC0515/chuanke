const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')
const { resolveMerchantId } = require('../../../utils/app-session')

const PLACEHOLDER_AVATAR = 'https://dummyimage.com/200x200/e8ecf1/8899aa&text=店'
const MAX_COVERS = 3

function padCoverSlots(list) {
  const arr = (list || []).slice(0, MAX_COVERS).map((x) => String(x || '').trim()).filter(Boolean)
  const slots = []
  for (let i = 0; i < MAX_COVERS; i++) slots.push(arr[i] || '')
  return slots
}

Page({
  data: {
    merchantId: '',
    statusBarHeight: 20,
    navPaddingTop: 64,
    scrollHeight: 500,
    loading: true,
    saving: false,
    /** 表单（与云函数 getShopSettings / updateShopSettings 对齐） */
    form: {
      name: '',
      logo: '',
      description: '',
      announcement: '',
      banner: '',
      pickupPoint: '',
      contactPhone: '',
      businessOpen: true,
      businessHoursStart: '09:00',
      businessHoursEnd: '18:00',
      coverImages: []
    },
    coverSlots: ['', '', ''],
    avatarDisplay: PLACEHOLDER_AVATAR,
    descLen: 0
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const sys = wx.getSystemInfoSync()
    const statusBarHeight = sys.statusBarHeight || 20
    const navInner = 44
    const navPaddingTop = statusBarHeight + navInner
    const scrollHeight = Math.max(200, (sys.windowHeight || 600) - navPaddingTop)
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    this.setData({
      merchantId,
      statusBarHeight,
      navPaddingTop,
      scrollHeight
    })
    if (merchantId) this.loadSettings()
    else {
      this.setData({ loading: false })
      wx.showToast({ title: '缺少商户ID', icon: 'none' })
    }
  },

  onBackTap() {
    wx.navigateBack({ delta: 1 })
  },

  /** 拉取云端店铺资料 */
  async loadSettings() {
    const mid = this.data.merchantId
    if (!mid) return
    this.setData({ loading: true })
    const res = await call('merchant', { action: 'getShopSettings', merchantId: mid }, { showError: true })
    this.setData({ loading: false })
    if (!res || res.code !== 0 || !res.data) return
    const d = res.data
    const form = {
      name: String(d.name || ''),
      logo: String(d.logo || ''),
      description: String(d.description || ''),
      announcement: String(d.announcement || ''),
      banner: String(d.banner || ''),
      pickupPoint: String(d.pickupPoint || ''),
      contactPhone: String(d.contactPhone || ''),
      businessOpen: d.businessOpen !== false,
      businessHoursStart: String(d.businessHoursStart || '09:00'),
      businessHoursEnd: String(d.businessHoursEnd || '18:00'),
      coverImages: Array.isArray(d.coverImages) ? d.coverImages.slice(0, MAX_COVERS) : []
    }
    const avatarDisplay = form.logo ? form.logo : PLACEHOLDER_AVATAR
    this.setData({
      form,
      coverSlots: padCoverSlots(form.coverImages),
      avatarDisplay,
      descLen: String(form.description || '').length
    })
  },

  onNameInput(e) {
    this.setData({ 'form.name': String(e.detail.value || '') })
  },

  onDescInput(e) {
    const v = String(e.detail.value || '')
    this.setData({ 'form.description': v, descLen: v.length })
  },

  onAnnounceInput(e) {
    this.setData({ 'form.announcement': String(e.detail.value || '') })
  },

  onPickupInput(e) {
    this.setData({ 'form.pickupPoint': String(e.detail.value || '') })
  },

  onPhoneInput(e) {
    const n = String(e.detail.value || '').replace(/\D/g, '').slice(0, 11)
    this.setData({ 'form.contactPhone': n })
  },

  onBusinessOpenChange(e) {
    this.setData({ 'form.businessOpen': !!e.detail.value })
  },

  onTimeStartChange(e) {
    this.setData({ 'form.businessHoursStart': String(e.detail.value || '09:00') })
  },

  onTimeEndChange(e) {
    this.setData({ 'form.businessHoursEnd': String(e.detail.value || '18:00') })
  },

  /** 选择店铺头像并上传云存储 */
  async onChooseLogoTap() {
    const mid = this.data.merchantId
    if (!mid || !wx.cloud) {
      wx.showToast({ title: '云能力不可用', icon: 'none' })
      return
    }
    const pick = () =>
      new Promise((resolve, reject) => {
        wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: ['album', 'camera'],
          success: (res) => {
            const f = res.tempFiles && res.tempFiles[0]
            if (f && f.tempFilePath) resolve(f.tempFilePath)
            else reject(new Error('no file'))
          },
          fail: reject
        })
      })
    let tempPath = ''
    try {
      tempPath = await pick()
    } catch (e) {
      return
    }
    const ext = (tempPath.split('.').pop() || 'jpg').replace(/[^a-z0-9]/gi, '') || 'jpg'
    const cloudPath = `merchant_uploads/${mid}/shop_logo_${Date.now()}.${ext}`
    wx.showLoading({ title: '上传中', mask: true })
    try {
      const up = await wx.cloud.uploadFile({ cloudPath, filePath: tempPath })
      const fileID = up.fileID
      if (!fileID) {
        wx.showToast({ title: '上传失败', icon: 'none' })
        return
      }
      this.setData({
        'form.logo': fileID,
        avatarDisplay: fileID
      })
    } catch (err) {
      console.warn('upload logo', err)
      wx.showToast({ title: '上传失败', icon: 'none' })
    } finally {
      wx.hideLoading()
    }
  },

  /** 在指定槽位上传封面图 */
  onAddCoverAtTap(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (Number.isNaN(index) || index < 0 || index >= MAX_COVERS) return
    this._uploadCoverAtIndex(index)
  },

  async _uploadCoverAtIndex(index) {
    const mid = this.data.merchantId
    if (!mid || !wx.cloud) return
    const pick = () =>
      new Promise((resolve, reject) => {
        wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: ['album', 'camera'],
          success: (res) => {
            const f = res.tempFiles && res.tempFiles[0]
            if (f && f.tempFilePath) resolve(f.tempFilePath)
            else reject(new Error('no file'))
          },
          fail: reject
        })
      })
    let tempPath = ''
    try {
      tempPath = await pick()
    } catch (e) {
      return
    }
    const ext = (tempPath.split('.').pop() || 'jpg').replace(/[^a-z0-9]/gi, '') || 'jpg'
    const cloudPath = `merchant_uploads/${mid}/shop_cover_${Date.now()}_${index}.${ext}`
    wx.showLoading({ title: '上传中', mask: true })
    try {
      const up = await wx.cloud.uploadFile({ cloudPath, filePath: tempPath })
      const fileID = up.fileID
      if (!fileID) {
        wx.showToast({ title: '上传失败', icon: 'none' })
        return
      }
      const slots = [...(this.data.coverSlots || ['', '', ''])]
      slots[index] = fileID
      const compact = slots.filter(Boolean).slice(0, MAX_COVERS)
      this.setData({
        'form.coverImages': compact,
        coverSlots: padCoverSlots(compact)
      })
      if (compact[0]) this.setData({ 'form.banner': compact[0] })
    } catch (err) {
      console.warn('upload cover', err)
      wx.showToast({ title: '上传失败', icon: 'none' })
    } finally {
      wx.hideLoading()
    }
  },

  onRemoveCoverTap(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (Number.isNaN(index) || index < 0) return
    const slots = [...(this.data.coverSlots || ['', '', ''])]
    slots[index] = ''
    const compact = slots.filter(Boolean)
    this.setData({
      'form.coverImages': compact,
      coverSlots: padCoverSlots(compact)
    })
    if (compact[0]) this.setData({ 'form.banner': compact[0] })
    else this.setData({ 'form.banner': '' })
  },

  onPreviewCoverTap(e) {
    const index = Number(e.currentTarget.dataset.index)
    const urls = (this.data.form.coverImages || []).filter(Boolean)
    const cur = urls[index]
    if (!cur) return
    wx.previewImage({ current: cur, urls })
  },

  /** 「更多」跳转（带 merchantId） */
  onMoreNavTap(e) {
    const url = String(e.currentTarget.dataset.url || '').trim()
    if (!url) return
    const mid = this.data.merchantId
    const q = mid ? `?merchantId=${encodeURIComponent(mid)}` : ''
    wx.navigateTo({
      url: `${url}${q}`,
      fail: () => wx.showToast({ title: '页面打开失败', icon: 'none' })
    })
  },

  async onSaveTap() {
    if (this.data.saving || this.data.loading) return
    const mid = String(this.data.merchantId || '').trim()
    const form = this.data.form || {}
    const name = String(form.name || '').trim()
    if (!name) {
      wx.showToast({ title: '请填写店铺名称', icon: 'none' })
      return
    }
    const phone = String(form.contactPhone || '').trim()
    if (phone && !/^1\d{10}$/.test(phone)) {
      wx.showToast({ title: '请输入正确手机号', icon: 'none' })
      return
    }
    this.setData({ saving: true })
    const payload = {
      merchantId: mid,
      name,
      logo: String(form.logo || '').trim(),
      description: String(form.description || '').trim(),
      announcement: String(form.announcement || '').trim(),
      banner: String(form.banner || '').trim(),
      pickupPoint: String(form.pickupPoint || '').trim(),
      contactPhone: phone,
      businessOpen: !!form.businessOpen,
      businessHoursStart: String(form.businessHoursStart || '09:00'),
      businessHoursEnd: String(form.businessHoursEnd || '18:00'),
      coverImages: (form.coverImages || []).filter(Boolean)
    }
    const res = await call('merchant', { action: 'updateShopSettings', ...payload }, { showError: true })
    this.setData({ saving: false })
    if (res && res.code === 0) {
      wx.showToast({ title: '已保存', icon: 'success' })
    }
  }
})
