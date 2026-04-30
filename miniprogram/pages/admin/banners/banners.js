const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')
/** 业务化跳转类型（与后端 targetType 一一对应） */
const TARGET_LABELS = ['无跳转', '跳转到商品', '跳转到服务', '跳转到店铺', '小程序内页面']
const TARGET_VALUES = ['none', 'product', 'service', 'shop', 'path']
/** 常用小程序页面（存 targetType=path，targetValue 为路径） */
const INTERNAL_PAGES = [
  { label: '首页', value: '/pages/index/index' },
  { label: '商城（商品列表）', value: '/pages/product/list/list' },
  { label: '服务列表', value: '/pages/service/list/list' },
  { label: '逛店铺', value: '/pages/shop/hall/hall' },
  { label: '校园资讯', value: '/pages/news/list/list' },
  { label: '消息中心', value: '/pages/message/index/index' },
  { label: '我的', value: '/pages/profile/index/index' }
]
const INTERNAL_PAGE_LABELS = INTERNAL_PAGES.map((p) => p.label)
const INTERNAL_PAGE_VALUES = INTERNAL_PAGES.map((p) => p.value)
const TARGET_TYPE_SUMMARY = {
  none: '无跳转',
  product: '商品',
  service: '服务',
  shop: '店铺',
  path: '小程序页',
  page: '小程序页',
  webview: '外链'
}
function defaultForm() {
  return {
    _id: '',
    imageUrl: '',
    title: '',
    subTitle: '',
    targetType: 'none',
    targetValue: '',
    targetPath: '',
    sortOrder: '0',
    enabled: true,
    startTime: '',
    endTime: ''
  }
}
function targetTypeToIndex(t) {
  const s = String(t || 'none')
  // 历史数据 webview 已下线，表单中按「无跳转」展示，保存后可改为其它类型
  if (s === 'webview') return 0
  const i = TARGET_VALUES.indexOf(s)
  return i >= 0 ? i : 0
}
function findInternalPageIndex(path) {
  const v = String(path || '').trim()
  const i = INTERNAL_PAGE_VALUES.indexOf(v)
  return i >= 0 ? i : -1
}
/** 今日 YYYY-MM-DD（用于 picker 默认值） */
function todayYmd() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}
/** 将 HH:mm 规范为两位小时、分钟 */
function padHm(t) {
  const parts = String(t || '').split(':')
  const h = String(Math.min(23, Math.max(0, parseInt(parts[0], 10) || 0))).padStart(2, '0')
  const mm = String(Math.min(59, Math.max(0, parseInt(parts[1], 10) || 0))).padStart(2, '0')
  return `${h}:${mm}`
}
/** 解析存储字符串「YYYY-MM-DD HH:mm」为日期、时间，供原生 picker */
function splitDateTime(str) {
  const s = String(str || '').trim()
  if (!s) return { date: '', time: '' }
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{1,2})/)
  if (m) return { date: m[1], time: padHm(m[2]) }
  const m2 = s.match(/^(\d{4}-\d{2}-\d{2})$/)
  if (m2) return { date: m[2], time: '00:00' }
  return { date: '', time: '' }
}
function joinStartDateTime(date, time) {
  const d = String(date || '').trim()
  if (!d) return ''
  return `${d} ${padHm(time || '00:00')}`
}
function joinEndDateTime(date, time) {
  const d = String(date || '').trim()
  if (!d) return ''
  return `${d} ${padHm(time || '23:59')}`
}
Page({
  /** 阻止弹层内点击冒泡关闭 */
  noop() {},
  data: {
    loading: false,
    saving: false,
    uploading: false,
    /** 是否展开「粘贴图片链接」高级选项 */
    showAdvancedUrl: false,
    list: [],
    editorVisible: false,
    targetTypeLabels: TARGET_LABELS,
    targetTypeValues: TARGET_VALUES,
    targetTypeIndex: 0,
    form: defaultForm(),
    /** 商品/服务/店铺搜索 */
    pickerKeyword: '',
    pickerSearching: false,
    pickerResults: [],
    /** 已选目标展示名 */
    selectedTargetLabel: '',
    /** 小程序页面 */
    internalPageLabels: INTERNAL_PAGE_LABELS,
    internalPageValues: INTERNAL_PAGE_VALUES,
    internalPageIndex: 0,
    /** 当前路径不在常用列表中 */
    pathIsCustom: false,
    pathCustomDraft: '',
    /** 跳转预览文案 */
    jumpPreviewText: '',
    /** 启用开关旁说明 */
    enableHintText: '',
    /** 展示时段：不限 / 自定义 */
    timeRangeMode: 'none',
    /** 原生 picker：开始/结束的日期与时间（与 form.startTime / endTime 同步） */
    timePick: {
      startDate: '',
      startTime: '',
      endDate: '',
      endTime: ''
    },
    /** 折叠：高级跳转（备用路径等） */
    showJumpAdvanced: false
  },
  onLoad() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.loadList()
  },
  onShow() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
    this.loadList()
  },
  onPullDownRefresh() {
    this.loadList().finally(() => wx.stopPullDownRefresh())
  },
  async loadList() {
    if (this.data.loading) return
    this.setData({ loading: true })
    try {
      const res = await call('system', { action: 'adminListBanners' }, { showError: true })
      if (res && res.code === 0 && res.data && Array.isArray(res.data.list)) {
        const list = res.data.list.map((row) => ({
          ...row,
          targetTypeLabel: TARGET_TYPE_SUMMARY[String(row.targetType || 'none')] || row.targetType
        }))
        this.setData({ list })
      }
    } finally {
      this.setData({ loading: false })
    }
  },
  onAddTap() {
    this.setData(
      {
        editorVisible: true,
        showAdvancedUrl: false,
        showJumpAdvanced: false,
        targetTypeIndex: 0,
        form: defaultForm(),
        pickerKeyword: '',
        pickerResults: [],
        pickerSearching: false,
        selectedTargetLabel: '',
        internalPageIndex: 0,
        pathIsCustom: false,
        pathCustomDraft: '',
        timeRangeMode: 'none',
        timePick: { startDate: '', startTime: '', endDate: '', endTime: '' }
      },
      () => {
        this.updateJumpPreview()
        this.updateEnableHint()
      }
    )
  },
  async onEditTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    const row = (this.data.list || []).find((x) => String(x._id) === id)
    if (!row) return
    const targetTypeRaw = String(row.targetType || 'none')
    const form = {
      _id: String(row._id || ''),
      imageUrl: String(row.imageUrl || ''),
      title: String(row.title || ''),
      subTitle: String(row.subTitle || ''),
      targetType: targetTypeRaw,
      targetValue: String(row.targetValue || ''),
      targetPath: String(row.targetPath || ''),
      sortOrder: String(row.sortOrder != null ? row.sortOrder : 0),
      enabled: row.enabled !== false,
      startTime: String(row.startTime || ''),
      endTime: String(row.endTime || '')
    }
    // 外链 webview 已下线：编辑时改为无跳转，避免残留类型无法预览
    if (targetTypeRaw === 'webview') {
      form.targetType = 'none'
      form.targetValue = ''
    }
    const targetType = String(form.targetType || 'none')
    const idx = targetTypeToIndex(targetType)
    const hasTime = !!(String(row.startTime || '').trim() || String(row.endTime || '').trim())
    const pathIdx = findInternalPageIndex(form.targetValue)
    const pathIsCustom = targetType === 'path' && pathIdx < 0 && !!String(form.targetValue || '').trim()
    this.setData({
      editorVisible: true,
      showAdvancedUrl: false,
      showJumpAdvanced: false,
      targetTypeIndex: idx,
      form,
      pickerKeyword: '',
      pickerResults: [],
      pickerSearching: false,
      selectedTargetLabel: '',
      internalPageIndex: pathIdx >= 0 ? pathIdx : 0,
      pathIsCustom,
      pathCustomDraft: pathIsCustom ? form.targetValue : '',
      timeRangeMode: hasTime ? 'range' : 'none',
      enableHintText: ''
    })
    this.updateEnableHint()
    this.syncTimePickFromForm(this.data.form)
    await this.resolveSelectedLabel(form)
    if (['product', 'service', 'shop'].includes(targetType)) {
      this.runPickerSearch()
    }
    this.updateJumpPreview()
  },
  onCloseEditor() {
    if (this.data.saving || this.data.uploading) return
    if (this._pickerTimer) clearTimeout(this._pickerTimer)
    this.setData({ editorVisible: false, showAdvancedUrl: false, showJumpAdvanced: false })
  },
  onToggleAdvancedUrl() {
    this.setData({ showAdvancedUrl: !this.data.showAdvancedUrl })
  },
  onToggleJumpAdvanced() {
    this.setData({ showJumpAdvanced: !this.data.showJumpAdvanced })
  },
  onTargetTypePick(e) {
    const idx = Number(e.detail.value || 0)
    const t = TARGET_VALUES[idx] || 'none'
    if (this._pickerTimer) clearTimeout(this._pickerTimer)
    this.setData({
      targetTypeIndex: idx,
      'form.targetType': t,
      'form.targetValue': '',
      'form.targetPath': '',
      pickerKeyword: '',
      pickerResults: [],
      pickerSearching: false,
      selectedTargetLabel: '',
      internalPageIndex: 0,
      pathIsCustom: false,
      pathCustomDraft: ''
    })
    if (['product', 'service', 'shop'].includes(t)) {
      this.runPickerSearch()
    }
    if (t === 'path') {
      const p0 = INTERNAL_PAGES[0]
      this.setData({
        'form.targetValue': p0.value,
        selectedTargetLabel: p0.label,
        pathIsCustom: false,
        pathCustomDraft: ''
      })
    }
    this.updateJumpPreview()
    this.updateEnableHint()
  },
  onFormInput(e) {
    const field = String(e.currentTarget.dataset.field || '')
    if (!field) return
    const v = e.detail.value
    this.setData({ [`form.${field}`]: field === 'enabled' ? Boolean(v) : String(v == null ? '' : v) })
    if (field === 'targetPath') {
      /* 仅高级区编辑 */
    }
    this.updateJumpPreview()
  },
  onEnabledChange(e) {
    this.setData({ 'form.enabled': Boolean(e.detail.value) })
    this.updateEnableHint()
    this.updateJumpPreview()
  },
  updateTimeRangeModeFromFields() {
    const f = this.data.form || {}
    const has = !!(String(f.startTime || '').trim() || String(f.endTime || '').trim())
    this.setData({ timeRangeMode: has ? 'range' : 'none' })
  },
  /** 根据 form 同步到 timePick（编辑进入时调用） */
  syncTimePickFromForm(form) {
    const f = form || this.data.form || {}
    const ss = splitDateTime(f.startTime)
    const ee = splitDateTime(f.endTime)
    this.setData({
      timePick: {
        startDate: ss.date,
        startTime: ss.time || (ss.date ? '00:00' : ''),
        endDate: ee.date,
        endTime: ee.time || (ee.date ? '23:59' : '')
      }
    })
  },
  /** 快捷：不限时间 */
  onTimePresetClear() {
    this.setData({
      timeRangeMode: 'none',
      'form.startTime': '',
      'form.endTime': '',
      timePick: { startDate: '', startTime: '', endDate: '', endTime: '' }
    })
    this.updateJumpPreview()
    this.updateEnableHint()
  },
  /** 快捷：自定义时段 */
  onTimePresetRange() {
    const f = this.data.form || {}
    const has = String(f.startTime || '').trim() || String(f.endTime || '').trim()
    if (!has) {
      const day = todayYmd()
      this.setData({
        timeRangeMode: 'range',
        timePick: {
          startDate: day,
          startTime: '09:00',
          endDate: '',
          endTime: ''
        },
        'form.startTime': joinStartDateTime(day, '09:00'),
        'form.endTime': ''
      })
    } else {
      this.setData({ timeRangeMode: 'range' })
      this.syncTimePickFromForm(f)
    }
    this.updateEnableHint()
    this.updateJumpPreview()
  },
  onStartDateChange(e) {
    const date = String(e.detail.value || '')
    const tp = this.data.timePick || {}
    const st = tp.startTime || '00:00'
    this.setData({
      'timePick.startDate': date,
      'timePick.startTime': st,
      'form.startTime': joinStartDateTime(date, st)
    })
    this.updateTimeRangeModeFromFields()
    this.updateEnableHint()
    this.updateJumpPreview()
  },
  onStartTimeChange(e) {
    const time = padHm(e.detail.value)
    const tp = this.data.timePick || {}
    const sd = tp.startDate || todayYmd()
    this.setData({
      'timePick.startTime': time,
      'timePick.startDate': tp.startDate || sd,
      'form.startTime': joinStartDateTime(tp.startDate || sd, time)
    })
    this.updateTimeRangeModeFromFields()
    this.updateEnableHint()
    this.updateJumpPreview()
  },
  onEndDateChange(e) {
    const date = String(e.detail.value || '')
    const tp = this.data.timePick || {}
    const et = tp.endTime || '23:59'
    this.setData({
      'timePick.endDate': date,
      'timePick.endTime': et,
      'form.endTime': joinEndDateTime(date, et)
    })
    this.updateTimeRangeModeFromFields()
    this.updateEnableHint()
    this.updateJumpPreview()
  },
  onEndTimeChange(e) {
    const time = padHm(e.detail.value)
    const tp = this.data.timePick || {}
    const ed = tp.endDate || todayYmd()
    this.setData({
      'timePick.endTime': time,
      'timePick.endDate': tp.endDate || ed,
      'form.endTime': joinEndDateTime(tp.endDate || ed, time)
    })
    this.updateTimeRangeModeFromFields()
    this.updateEnableHint()
    this.updateJumpPreview()
  },
  /** 不限制结束时间 */
  onClearEndTime() {
    this.setData({
      'form.endTime': '',
      'timePick.endDate': '',
      'timePick.endTime': ''
    })
    this.updateEnableHint()
    this.updateJumpPreview()
  },
  updateEnableHint() {
    const f = this.data.form || {}
    if (!f.enabled) {
      this.setData({ enableHintText: '关闭后，首页访客将不会看到此轮播' })
      return
    }
    const hasRange = !!(String(f.startTime || '').trim() || String(f.endTime || '').trim())
    if (hasRange) {
      this.setData({ enableHintText: '开启后，仅在下方时段内展示；其它时间自动隐藏' })
    } else {
      this.setData({ enableHintText: '开启后长期展示（未设置开始/结束时间即不限制）' })
    }
  },
  onPickerKeywordInput(e) {
    const kw = String(e.detail.value || '')
    this.setData({ pickerKeyword: kw })
    if (this._pickerTimer) clearTimeout(this._pickerTimer)
    this._pickerTimer = setTimeout(() => this.runPickerSearch(), 380)
  },
  onPickerSearchConfirm() {
    this.runPickerSearch()
  },
  async runPickerSearch() {
    const t = TARGET_VALUES[this.data.targetTypeIndex] || 'none'
    if (!['product', 'service', 'shop'].includes(t)) return
    const kw = String(this.data.pickerKeyword || '').trim()
    this.setData({ pickerSearching: true })
    try {
      if (t === 'product') {
        const res = await call('product', { action: 'getList', page: 1, pageSize: 15, keyword: kw }, { showError: false })
        const list = res && res.data && Array.isArray(res.data.list) ? res.data.list : []
        this.setData({
          pickerResults: list.map((p) => ({
            id: String(p._id || ''),
            title: String(p.name || '未命名商品'),
            sub: String(p.merchantName || '')
          }))
        })
        return
      }
      if (t === 'service') {
        const res = await call('service', { action: 'getList', page: 1, pageSize: 15, keyword: kw }, { showError: false })
        const list = res && res.data && Array.isArray(res.data.list) ? res.data.list : []
        this.setData({
          pickerResults: list.map((s) => ({
            id: String(s._id || ''),
            title: String(s.name || '未命名服务'),
            sub: String(s.merchantName || '')
          }))
        })
        return
      }
      if (t === 'shop') {
        const res = await call(
          'merchant',
          { action: 'listForHome', pageSize: 30, keyword: kw },
          { showError: false }
        )
        const list = res && res.data && Array.isArray(res.data.list) ? res.data.list : []
        this.setData({
          pickerResults: list.map((m) => ({
            id: String(m.merchantId || ''),
            title: String(m.name || '未命名店铺'),
            sub: m.isCertified ? '学院认证' : ''
          }))
        })
      }
    } finally {
      this.setData({ pickerSearching: false })
    }
  },
  onPickResult(e) {
    const kind = String(e.currentTarget.dataset.kind || '')
    const id = String(e.currentTarget.dataset.id || '')
    const title = String(e.currentTarget.dataset.title || '')
    if (!id) return
    if (kind === 'product') {
      this.setData({
        'form.targetType': 'product',
        'form.targetValue': id,
        selectedTargetLabel: title
      })
    } else if (kind === 'service') {
      this.setData({
        'form.targetType': 'service',
        'form.targetValue': id,
        selectedTargetLabel: title
      })
    } else if (kind === 'shop') {
      this.setData({
        'form.targetType': 'shop',
        'form.targetValue': id,
        selectedTargetLabel: title
      })
    }
    this.updateJumpPreview()
  },
  onClearPickTarget() {
    this.setData({
      'form.targetValue': '',
      selectedTargetLabel: ''
    })
    this.updateJumpPreview()
  },
  onInternalPagePick(e) {
    const idx = Number(e.detail.value || 0)
    const p = INTERNAL_PAGES[idx]
    if (!p) return
    this.setData({
      internalPageIndex: idx,
      pathIsCustom: false,
      pathCustomDraft: '',
      'form.targetType': 'path',
      'form.targetValue': p.value,
      selectedTargetLabel: p.label
    })
    this.updateJumpPreview()
  },
  onPathCustomInput(e) {
    const v = String(e.detail.value || '')
    this.setData({ pathCustomDraft: v, 'form.targetValue': v, selectedTargetLabel: v ? `自定义：${v}` : '' })
    this.updateJumpPreview()
  },
  onUseCustomPathTap() {
    const cur = INTERNAL_PAGE_VALUES[this.data.internalPageIndex] || ''
    this.setData({
      pathIsCustom: true,
      pathCustomDraft: cur,
      'form.targetValue': cur,
      selectedTargetLabel: cur ? `自定义：${cur}` : ''
    })
    this.updateJumpPreview()
  },
  /** 从自定义路径返回常用页面列表 */
  onBackToPresetPath() {
    const idx = Math.max(0, Number(this.data.internalPageIndex) || 0)
    const p = INTERNAL_PAGES[idx] || INTERNAL_PAGES[0]
    this.setData({
      pathIsCustom: false,
      pathCustomDraft: '',
      'form.targetValue': p.value,
      selectedTargetLabel: p.label
    })
    this.updateJumpPreview()
  },
  updateJumpPreview() {
    const f = this.data.form || {}
    const t = String(f.targetType || 'none')
    let jumpPreviewText = ''
    if (t === 'none') {
      jumpPreviewText = '预览：用户点击此图不会跳转'
    } else if (t === 'product') {
      jumpPreviewText = this.data.selectedTargetLabel
        ? `预览：将打开商品「${this.data.selectedTargetLabel}」`
        : '请搜索并点选一条商品'
    } else if (t === 'service') {
      jumpPreviewText = this.data.selectedTargetLabel
        ? `预览：将打开服务「${this.data.selectedTargetLabel}」`
        : '请搜索并点选一条服务'
    } else if (t === 'shop') {
      jumpPreviewText = this.data.selectedTargetLabel
        ? `预览：将打开店铺「${this.data.selectedTargetLabel}」`
        : '请搜索并点选一家店铺'
    } else if (t === 'path') {
      jumpPreviewText = this.data.selectedTargetLabel
        ? `预览：将打开页面「${this.data.selectedTargetLabel}」`
        : '请选择小程序页面'
    } else {
      jumpPreviewText = ''
    }
    this.setData({ jumpPreviewText })
  },
  async resolveSelectedLabel(form) {
    const t = String(form.targetType || 'none')
    const id = String(form.targetValue || '').trim()
    if (t === 'product' && id) {
      const res = await call('product', { action: 'getDetail', productId: id }, { showError: false })
      if (res && res.code === 0 && res.data && res.data.name) {
        this.setData({ selectedTargetLabel: String(res.data.name) })
        return
      }
      this.setData({ selectedTargetLabel: `（商品可能已下架）${id.slice(0, 10)}` })
      return
    }
    if (t === 'service' && id) {
      const res = await call('service', { action: 'getDetail', serviceId: id }, { showError: false })
      if (res && res.code === 0 && res.data && res.data.name) {
        this.setData({ selectedTargetLabel: String(res.data.name) })
        return
      }
      this.setData({ selectedTargetLabel: `（服务可能已下架）${id.slice(0, 10)}` })
      return
    }
    if (t === 'shop' && id) {
      const res = await call('merchant', { action: 'getById', merchantId: id }, { showError: false })
      if (res && res.code === 0 && res.data && res.data.name) {
        this.setData({ selectedTargetLabel: String(res.data.name) })
        return
      }
      this.setData({ selectedTargetLabel: `店铺 ${id.slice(0, 10)}` })
      return
    }
    if (t === 'path' && id) {
      const pi = findInternalPageIndex(id)
      if (pi >= 0) {
        this.setData({ selectedTargetLabel: INTERNAL_PAGES[pi].label })
        return
      }
      this.setData({ selectedTargetLabel: `自定义：${id}` })
      return
    }
  },
  async onChooseImageTap() {
    if (this.data.saving) return
    if (!wx.cloud || !wx.cloud.uploadFile) {
      wx.showToast({ title: '请使用支持云开发的基础库', icon: 'none' })
      return
    }
    try {
      const choose = await wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sizeType: ['compressed']
      }).catch(() => null)
      if (!choose || !choose.tempFiles || !choose.tempFiles.length) return
      let filePath = choose.tempFiles[0].tempFilePath
      if (typeof wx.compressImage === 'function') {
        filePath = await new Promise((resolve) => {
          wx.compressImage({
            src: filePath,
            quality: 80,
            compressedWidth: 1680,
            fail: () => resolve(filePath),
            success: (r) => resolve(r.tempFilePath || filePath)
          })
        })
      }
      this.setData({ uploading: true })
      const cloudPath = `banners/admin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`
      const up = await wx.cloud.uploadFile({ cloudPath, filePath }).catch(() => null)
      if (!up || !up.fileID) {
        wx.showToast({ title: '上传失败', icon: 'none' })
        return
      }
      this.setData({ 'form.imageUrl': up.fileID })
    } finally {
      this.setData({ uploading: false })
    }
  },
  async onSaveTap() {
    if (this.data.saving || this.data.uploading) return
    const f = this.data.form || {}
    if (!String(f.imageUrl || '').trim()) {
      wx.showToast({ title: '请先上传轮播图', icon: 'none' })
      return
    }
    const t = String(f.targetType || 'none')
    if (t === 'product' || t === 'service' || t === 'shop') {
      if (!String(f.targetValue || '').trim()) {
        wx.showToast({ title: '请选择跳转目标', icon: 'none' })
        return
      }
    }
    if (t === 'path') {
      const pathVal = this.data.pathIsCustom
        ? String(this.data.pathCustomDraft || '').trim()
        : String(f.targetValue || '').trim()
      if (!pathVal || pathVal.indexOf('/pages/') !== 0) {
        wx.showToast({ title: '请选择或填写有效的小程序路径', icon: 'none' })
        return
      }
    }
    this.setData({ saving: true })
    try {
      let targetValue = String(f.targetValue || '').trim()
      if (t === 'path' && this.data.pathIsCustom) {
        targetValue = String(this.data.pathCustomDraft || '').trim()
      }
      const banner = {
        _id: f._id || undefined,
        imageUrl: String(f.imageUrl || '').trim(),
        title: String(f.title || '').trim(),
        subTitle: String(f.subTitle || '').trim(),
        targetType: t,
        targetValue,
        targetPath: String(f.targetPath || '').trim(),
        sortOrder: Number(f.sortOrder) || 0,
        enabled: f.enabled !== false,
        startTime: String(f.startTime || '').trim(),
        endTime: String(f.endTime || '').trim()
      }
      const res = await call(
        'system',
        { action: 'adminUpsertBanner', banner },
        { showError: true, loading: true, loadingText: '保存中...' }
      )
      if (res && res.code === 0) {
        wx.showToast({ title: '已保存', icon: 'success' })
        this.setData({ editorVisible: false })
        await this.loadList()
      }
    } finally {
      this.setData({ saving: false })
    }
  },
  onDeleteTap(e) {
    const id = String(e.currentTarget.dataset.id || '')
    if (!id) return
    wx.showModal({
      title: '删除轮播',
      content: '确定删除该条？首页将立即不再展示。',
      success: async (r) => {
        if (!r.confirm) return
        const res = await call('system', { action: 'adminDeleteBanner', bannerId: id }, { showError: true })
        if (res && res.code === 0) {
          wx.showToast({ title: '已删除', icon: 'success' })
          this.loadList()
        }
      }
    })
  }
})
