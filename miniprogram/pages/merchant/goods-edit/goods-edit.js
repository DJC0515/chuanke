const { call } = require('../../../utils/request')
const { yuanToFen, fenToYuan } = require('../../../utils/price')
const { guardRole } = require('../../../utils/role-guard')
const { refreshMerchantMessageBadge } = require('../../../utils/merchant-message-badge')
const { resolveMerchantId } = require('../../../utils/app-session')
const {
  PRODUCT_CATEGORY_OPTIONS_PHYSICAL,
  categoryIndexForPhysicalPicker,
  SERVICE_CATEGORY_ID
} = require('../../../utils/product-categories')

/**
 * 状态与数据流（与《给开发者的技术要点说明》对齐）
 * - skuDisplayMode: 'single' | 'multiple' — 前端语义；提交时映射云端 skuMode: 'none' | 'matrix'
 * - skuEnabled + skuRows + updateTotalStockHint — 多规格库存联动（主界面只读区 + 引导页绿条）
 */

/** 实物品类选项见 utils/product-categories（与商城「找一找」一致） */

/**
 * 将本地临时图片批量上传至云存储，返回 cloud fileID 列表（供 merchantCreate 写入库）
 * 多图并行上传，文件名带序号避免冲突
 */
function uploadTempFiles(merchantId, tempPaths) {
  const mid = String(merchantId || 'unknown').replace(/[^\w-]/g, '_')
  const base = Date.now()
  const tasks = tempPaths.map((filePath, i) => {
    const cloudPath = `merchant_uploads/${mid}/${base}_${i}_${Math.random().toString(36).slice(2, 8)}.jpg`
    return new Promise((resolve, reject) => {
      wx.cloud.uploadFile({
        cloudPath,
        filePath,
        success: (res) => resolve(res.fileID),
        fail: reject
      })
    })
  })
  return Promise.all(tasks)
}

/**
 * 上传前压缩本地图，减小体积加快上传（失败则沿用原路径）
 */
function compressLocalImage(filePath) {
  return new Promise((resolve) => {
    if (!wx.compressImage) {
      resolve(filePath)
      return
    }
    wx.compressImage({
      src: filePath,
      quality: 78,
      compressedWidth: 1680,
      fail: () => resolve(filePath),
      success: (res) => resolve(res.tempFilePath || filePath)
    })
  })
}

/**
 * 上传前检查本地临时文件是否仍存在（失效时微信会报 file not found）
 */
function assertLocalFileReadable(filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileInfo({
      filePath,
      success: () => resolve(),
      fail: (e) => {
        const err = e || {}
        err._isFileMissing = true
        err.errMsg = err.errMsg || 'getFileInfo:fail file not found'
        reject(err)
      }
    })
  })
}

/**
 * 是否应作为本地上传的临时路径（非 cloud://；排除纯网络图需另处理）
 */
function isLikelyLocalTempPath(p) {
  const s = String(p || '').trim()
  if (!s || s.indexOf('cloud://') === 0) return false
  if (/^https?:\/\//i.test(s)) {
    return s.indexOf('http://tmp/') === 0
  }
  return true
}

/**
 * 按顺序解析图片：已是 cloud:// 则保留；本地图先批量压缩再并行上传（比逐张串行快）
 */
async function resolveImageFileIds(merchantId, images) {
  const ordered = []
  const localPaths = []
  let uploadIndex = 0
  for (let i = 0; i < images.length; i++) {
    const p = String(images[i] || '').trim()
    if (!p) continue
    if (p.indexOf('cloud://') === 0) {
      ordered.push({ type: 'cloud', value: p })
    } else {
      if (!isLikelyLocalTempPath(p)) {
        const err = new Error('invalid_path')
        err.errMsg = '图片路径无效：请删除该图并重新从相册或相机选择'
        err._uploadBatchIndex = uploadIndex + 1
        err._imageListIndex = i + 1
        throw err
      }
      uploadIndex += 1
      ordered.push({ type: 'local', path: p, imageListIndex: i + 1, batchIndex: uploadIndex })
      localPaths.push(p)
    }
  }
  if (localPaths.length === 0) {
    return ordered.map((x) => x.value).filter(Boolean)
  }
  for (let k = 0; k < localPaths.length; k++) {
    try {
      await assertLocalFileReadable(localPaths[k])
    } catch (e) {
      const err = e || {}
      const item = ordered.find((o) => o.type === 'local' && o.path === localPaths[k])
      err._uploadBatchIndex = item ? item.batchIndex : k + 1
      err._imageListIndex = item ? item.imageListIndex : k + 1
      throw err
    }
  }
  const compressed = await Promise.all(localPaths.map((p) => compressLocalImage(p)))
  let uploaded
  try {
    uploaded = await uploadTempFiles(merchantId, compressed)
  } catch (e) {
    const err = e || {}
    err._uploadBatchIndex = 1
    throw err
  }
  let u = 0
  const out = []
  for (const item of ordered) {
    if (item.type === 'cloud') {
      out.push(item.value)
    } else {
      out.push(uploaded[u])
      u += 1
    }
  }
  return out
}

/**
 * 将 wx / 云存储错误转为可读说明（用于弹窗）
 */
function formatUploadError(err) {
  if (!err) return '未知错误，请重试'
  const idx = err._uploadBatchIndex
  const prefix = idx ? `第 ${idx} 张新选图片：` : ''

  if (err._isFileMissing || (String(err.errMsg || '').toLowerCase().includes('file not found'))) {
    return (
      prefix +
      '本地临时文件已失效（常见于选图后长时间未保存、或开发者工具缓存清理）。请删除该图后重新选择，再点保存。'
    )
  }

  let raw = ''
  if (typeof err === 'string') {
    raw = err
  } else if (err && typeof err === 'object') {
    raw = err.errMsg != null && err.errMsg !== '' ? String(err.errMsg) : ''
    if (!raw && err.message != null) raw = String(err.message)
  }
  raw = String(raw || '').trim()
  if (!raw || raw === 'undefined') {
    raw = '上传失败，请重试'
  }

  const lower = raw.toLowerCase()

  if (lower.includes('quota') || lower.includes('exceed') || (lower.includes('storage') && lower.includes('limit'))) {
    return prefix + '云存储空间不足或超出配额，请在云开发控制台扩容或清理文件。'
  }
  if (lower.includes('permission') || lower.includes('auth deny')) {
    return prefix + '无存储上传权限，请检查云开发环境与本地上传权限。'
  }
  if (lower.includes('file') && (lower.includes('size') || lower.includes('large'))) {
    return prefix + '文件过大，请压缩图片或换一张重试。'
  }
  if (lower.includes('timeout')) {
    return prefix + '网络超时，请检查网络后重试。'
  }
  if (lower.includes('invalid_path') || raw.includes('路径无效')) {
    return prefix + raw
  }

  let tail = raw
    .replace(/^cloud\.uploadfile:fail\s*/i, '')
    .replace(/^uploadfile:fail\s*/i, '')
    .replace(/^createuploadtask:fail\s*/i, '')
    .replace(/^undefined\s*\.?\s*/i, '')
    .trim()
  if (!tail) tail = raw
  if (tail.length > 120) tail = `${tail.slice(0, 117)}…`
  return (prefix || '图片上传失败：') + tail
}

/**
 * 云函数返回的业务错误展示（call 已关闭自动 toast 时由页面统一弹窗）
 */
function showSaveFailModal(title, content) {
  const text = String(content || '请稍后重试').trim() || '请稍后重试'
  wx.showModal({
    title: title || '保存失败',
    content: text.length > 300 ? `${text.slice(0, 297)}…` : text,
    showCancel: false,
    confirmText: '知道了'
  })
}

/** 多组规格值做笛卡尔积，得到二维数组 */
function cartesianValueLists(lists) {
  if (!lists.length) return [[]]
  return lists.reduce((acc, arr) => {
    const out = []
    acc.forEach((a) => {
      arr.forEach((v) => out.push(a.concat([v])))
    })
    return out
  }, [[]])
}

/** 从库中 timeTemplate 解析为表单状态（与 getAvailableSlots 使用同一结构） */
function parseTemplateToSchedule(timeTemplate) {
  const t0 = (timeTemplate && timeTemplate[0]) || {}
  let days = Array.isArray(t0.dayOfWeek) ? t0.dayOfWeek.slice() : [1, 2, 3, 4, 5, 6, 7]
  days = days.filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b)
  if (days.length === 0) days = [1, 2, 3, 4, 5, 6, 7]
  let slots = (t0.slots || []).map((s) => ({
    start: String(s.start || '').trim(),
    end: String(s.end || '').trim(),
    maxBookings: String(Math.max(1, Math.floor(Number(
      s.maxBookings != null ? s.maxBookings : (
        s.maxBooking != null ? s.maxBooking : (
          s.capacity != null ? s.capacity : (
            s.quota != null ? s.quota : (
              s.limit != null ? s.limit : 1
            )
          )
        )
      )
    ))))
  })).filter((s) => s.start && s.end)
  if (slots.length === 0) {
    slots = [
      { start: '09:00', end: '12:00', maxBookings: '1' },
      { start: '14:00', end: '18:00', maxBookings: '1' }
    ]
  }
  return { selectedWeekDays: days, slotRows: slots }
}

/** 组装写入云端的 timeTemplate */
function buildTimeTemplate(selectedWeekDays, slotRows) {
  const days = (selectedWeekDays || []).filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b)
  const slots = (slotRows || [])
    .map((r) => ({
      start: String(r.start || '').trim(),
      end: String(r.end || '').trim(),
      maxBookings: Math.max(1, Math.floor(Number(r.maxBookings || 1)))
    }))
    .filter((r) => r.start && r.end)
  if (days.length === 0 || slots.length === 0) return []
  return [{ dayOfWeek: days, slots }]
}

/** 校验服务可预约配置 */
function validateServiceSchedule(selectedWeekDays, slotRows) {
  if (!selectedWeekDays || selectedWeekDays.length === 0) {
    return '请至少选择一天可预约'
  }
  if (!slotRows || slotRows.length === 0) {
    return '请至少保留一个时段'
  }
  const timeRe = /^\d{2}:\d{2}$/
  for (let i = 0; i < slotRows.length; i++) {
    const r = slotRows[i]
    const s = String(r.start || '').trim()
    const t = String(r.end || '').trim()
    if (!timeRe.test(s) || !timeRe.test(t)) {
      return `第${i + 1}个时段请使用 HH:mm（如 09:00）`
    }
    if (s >= t) {
      return `第${i + 1}个时段结束时间需晚于开始`
    }
    const maxBookings = Math.floor(Number(r.maxBookings || 0))
    if (!Number.isFinite(maxBookings) || maxBookings < 1) {
      return `第${i + 1}个时段最大预约数需为正整数`
    }
  }
  return ''
}

Page({
  data: {
    editMode: false,
    productId: '',
    serviceId: '',
    loadingDetail: false,
    /** 服务：可预约星期 1–7（周一=1 … 周日=7，与云端一致） */
    weekDayOptions: [
      { v: 1, label: '周一' },
      { v: 2, label: '周二' },
      { v: 3, label: '周三' },
      { v: 4, label: '周四' },
      { v: 5, label: '周五' },
      { v: 6, label: '周六' },
      { v: 7, label: '周日' }
    ],
    selectedWeekDays: [1, 2, 3, 4, 5, 6, 7],
    slotRows: [
      { start: '09:00', end: '12:00', maxBookings: '1' },
      { start: '14:00', end: '18:00', maxBookings: '1' }
    ],
    mode: 'product',
    merchantId: '',
    name: '',
    subtitle: '',
    priceYuan: '',
    stock: '99',
    pickupPoint: '到店自提',
    description: '',
    images: [],
    priceUnit: '次',
    duration: '60',
    providerIntro: '',
    submitting: false,
    /** 店铺规格模板（多店铺各自维护） */
    specTemplates: [],
    specModalVisible: false,
    templateFormId: '',
    templateFormName: '',
    templateFormValuesText: '',
    /** 多规格（云端仍用 sku/matrix，界面称「选项与型号」） */
    skuEnabled: false,
    selectedTemplateIds: [],
    skuSpecOrder: [],
    skuRows: [],
    /** 规格设置全屏引导层 */
    specSheetVisible: false,
    /** none | multi — 是否有多选项 */
    specChoice: 'none',
    /** 在引导页内展开「添加一个选项类型」表单 */
    showInlineAddOption: false,
    /** 多规格时总库存展示文案 */
    computedTotalStockText: '',
    /** 与文档一致：single=无多规格 | multiple=多型号 */
    skuDisplayMode: 'single',
    /** 实物可选品类（不含「预约」；预约仅用于服务） */
    productCategoryOptions: PRODUCT_CATEGORY_OPTIONS_PHYSICAL,
    categoryIndex: 0,
    /** 分类选择底部面板是否展示 */
    categorySheetVisible: false,
    /** 多规格提交校验：与 skuRows 同索引，true 表示该行需补全 */
    skuRowErrors: [],
    merchantMessageBadge: 0
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    const app = getApp()
    const merchantId = resolveMerchantId(app, options.merchantId)
    const serviceId = String(options.serviceId || '').trim()
    const productId = String(options.productId || '').trim()
    const editMode = Boolean(serviceId || productId)

    if (editMode) {
      if (serviceId) {
        this.setData({
          merchantId,
          editMode: true,
          serviceId,
          mode: 'service'
        })
        this.applyNavTitle('service', true)
      } else {
        this.setData({
          merchantId,
          editMode: true,
          productId,
          mode: 'product'
        })
        this.applyNavTitle('product', true)
      }
      if (this.data.mode === 'product') {
        this.loadSpecTemplates()
      }
      this.loadMerchantDetail()
      return
    }

    const mode = String(options.mode || 'product') === 'service' ? 'service' : 'product'
    this.setData({ merchantId, mode })
    this.applyNavTitle(mode, false)
    if (mode === 'product') {
      this.loadSpecTemplates()
    }
  },

  onShow() {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    refreshMerchantMessageBadge(this).catch(() => {})
  },

  applyNavTitle(mode, edit) {
    const titles = edit
      ? { product: '编辑商品', service: '编辑服务' }
      : { product: '发布商品', service: '发布服务' }
    wx.setNavigationBarTitle({
      title: mode === 'service' ? titles.service : titles.product
    })
  },

  async loadSpecTemplates() {
    const merchantId = String(this.data.merchantId || '').trim()
    if (!merchantId) return
    const res = await call('product', { action: 'listSpecTemplates', merchantId }, { showError: false })
    if (res && res.code === 0 && res.data && Array.isArray(res.data.list)) {
      this.setData({ specTemplates: res.data.list })
    }
  },

  openSpecModal(e) {
    const id = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '')
    if (id) {
      const t = (this.data.specTemplates || []).find((x) => String(x._id) === id)
      const vals = (t && t.values) || []
      const text = vals.map((v) => (v && v.value != null ? String(v.value) : '')).filter(Boolean).join('\n')
      this.setData({
        specModalVisible: true,
        templateFormId: id,
        templateFormName: (t && t.name) || '',
        templateFormValuesText: text
      })
    } else {
      this.setData({
        showInlineAddOption: true,
        templateFormId: '',
        templateFormName: '',
        templateFormValuesText: ''
      })
    }
  },

  closeSpecModal() {
    this.setData({ specModalVisible: false })
  },

  noop() {},

  /** 总库存：各型号库存之和（仅展示） */
  updateTotalStockHint() {
    const rows = this.data.skuRows || []
    if (!this.data.skuEnabled || !rows.length) {
      this.setData({ computedTotalStockText: '' })
      return
    }
    const sum = rows.reduce((s, r) => s + Math.max(0, Math.floor(Number(r.stock) || 0)), 0)
    this.setData({ computedTotalStockText: String(sum) })
  },

  openSpecSheet() {
    if (this.data.mode !== 'product') {
      wx.showToast({ title: '当前仅实物商品支持多选项', icon: 'none' })
      return
    }
    const choice = this.data.skuEnabled ? 'multi' : 'none'
    this.setData({
      specSheetVisible: true,
      specChoice: choice,
      showInlineAddOption: false
    })
    this.loadSpecTemplates()
    this.updateTotalStockHint()
    this.syncSkuDisplayMode()
  },

  closeSpecSheet() {
    const multi = this.data.specChoice === 'multi' && this.data.skuEnabled
    const noRows = !(this.data.skuRows && this.data.skuRows.length)
    if (multi && noRows) {
      wx.showModal({
        title: '提示',
        content:
          '你已选择「有多选项」，但尚未生成型号。返回后主界面信息仍会保留，可随时再点「有多种规格或套餐？点此设置」继续。',
        confirmText: '返回',
        cancelText: '留在本页',
        success: (r) => {
          if (r.confirm) this.closeSpecSheetForce()
        }
      })
      return
    }
    this.closeSpecSheetForce()
  },

  closeSpecSheetForce() {
    this.setData({
      specSheetVisible: false,
      showInlineAddOption: false,
      specModalVisible: false
    })
  },

  /** 与《技术要点》命名对齐 */
  syncSkuDisplayMode() {
    this.setData({ skuDisplayMode: this.data.skuEnabled ? 'multiple' : 'single' })
  },

  /** 多规格：库存未填或非法则标红 */
  computeSkuRowErrors(rows) {
    const list = Array.isArray(rows) ? rows : []
    return list.map((r) => {
      const st = String(r && r.stock != null ? r.stock : '').trim()
      if (st === '') return true
      const n = Math.floor(Number(st))
      if (!Number.isFinite(n) || n < 0) return true
      return false
    })
  },

  clearSkuRowErrors() {
    if ((this.data.skuRowErrors || []).some(Boolean)) {
      this.setData({ skuRowErrors: [] })
    }
  },

  /** 分类：仅实物可选；服务预约类目固定为「预约」不可点 */
  onCategoryTap() {
    if (this.data.mode !== 'product') return
    this.setData({ categorySheetVisible: true })
  },

  onCategorySheetClose() {
    this.setData({ categorySheetVisible: false })
  },

  /** 阻止面板内触控冒泡到遮罩（含滑动穿透） */
  onCategorySheetPanelCatch() {},

  onCategorySheetPick(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const opts = this.data.productCategoryOptions || PRODUCT_CATEGORY_OPTIONS_PHYSICAL
    const max = opts.length
    if (!Number.isFinite(idx) || idx < 0 || idx >= max) return
    this.setData({ categoryIndex: idx, categorySheetVisible: false })
  },

  onPickSpecChoice(e) {
    const choice = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.choice) || '')
    if (choice === 'none') {
      this.setData({
        specChoice: 'none',
        skuEnabled: false,
        skuRows: [],
        skuSpecOrder: [],
        selectedTemplateIds: [],
        skuRowErrors: []
      })
    } else if (choice === 'multi') {
      this.setData({ specChoice: 'multi', skuEnabled: true })
    }
    this.updateTotalStockHint()
    this.syncSkuDisplayMode()
  },

  toggleInlineAddOption() {
    this.setData({ showInlineAddOption: !this.data.showInlineAddOption })
  },

  startAddOption() {
    this.setData({
      showInlineAddOption: true,
      templateFormId: '',
      templateFormName: '',
      templateFormValuesText: ''
    })
  },

  onTemplateNameInput(e) {
    this.setData({ templateFormName: String(e.detail.value || '') })
  },

  onTemplateValuesInput(e) {
    this.setData({ templateFormValuesText: String(e.detail.value || '') })
  },

  async saveSpecTemplate() {
    const merchantId = String(this.data.merchantId || '').trim()
    if (!merchantId) return
    const name = String(this.data.templateFormName || '').trim()
    const lines = String(this.data.templateFormValuesText || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    const values = lines.map((value) => ({ value }))
    if (!name) {
      wx.showToast({ title: '请填写选项名称（如颜色、尺寸）', icon: 'none' })
      return
    }
    if (values.length === 0) {
      wx.showToast({ title: '请至少写一行可选项，每行一个', icon: 'none' })
      return
    }
    const payload = {
      action: 'saveSpecTemplate',
      merchantId,
      name,
      values
    }
    if (this.data.templateFormId) {
      payload.templateId = this.data.templateFormId
    }
    const res = await call('product', payload, { loading: true, loadingText: '保存中...' })
    if (res && res.code === 0) {
      wx.showToast({ title: '已保存', icon: 'success' })
      this.setData({ specModalVisible: false, showInlineAddOption: false })
      this.loadSpecTemplates()
    }
  },

  deleteSpecTemplate(e) {
    const id = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '')
    if (!id) return
    wx.showModal({
      title: '删除常用选项',
      content: '只会从「我的常用选项」里移除，已上架商品的型号数据不会变。确定删除？',
      success: async (r) => {
        if (!r.confirm) return
        const res = await call(
          'product',
          { action: 'removeSpecTemplate', merchantId: this.data.merchantId, templateId: id },
          { loading: true }
        )
        if (res && res.code === 0) {
          wx.showToast({ title: '已删除', icon: 'none' })
          const sel = (this.data.selectedTemplateIds || []).filter((x) => String(x) !== id)
          this.setData({ selectedTemplateIds: sel })
          this.loadSpecTemplates()
        }
      }
    })
  },

  onTemplateCheckTap(e) {
    const tid = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '')
    if (!tid) return
    let sel = (this.data.selectedTemplateIds || []).map((x) => String(x))
    const idx = sel.indexOf(tid)
    if (idx >= 0) {
      sel.splice(idx, 1)
    } else {
      if (sel.length >= 3) {
        wx.showToast({ title: '最多选 3 种选项哦', icon: 'none' })
        return
      }
      sel.push(tid)
    }
    this.setData({ selectedTemplateIds: sel })
  },

  buildSkuMatrix() {
    const ids = (this.data.selectedTemplateIds || []).map((x) => String(x))
    const templates = (this.data.specTemplates || []).filter((t) => ids.includes(String(t._id)))
    if (templates.length === 0) {
      wx.showToast({ title: '请先勾选本商品要用的选项', icon: 'none' })
      return
    }
    const specOrder = templates.map((t) => String(t.name || '').trim()).filter(Boolean)
    const valueLists = templates.map((t) => {
      const vs = Array.isArray(t.values) ? t.values : []
      return vs.map((v) => String(v && v.value != null ? v.value : '').trim()).filter(Boolean)
    })
    if (valueLists.some((l) => l.length === 0)) {
      wx.showToast({ title: '每个选项至少要有一个具体值', icon: 'none' })
      return
    }
    const combos = cartesianValueLists(valueLists)
    const defPrice = String(this.data.priceYuan || '').trim()
    const skuRows = combos.map((combo) => {
      const specs = specOrder.map((name, i) => ({ specName: name, specValue: combo[i] || '' }))
      return {
        specs,
        priceYuan: defPrice,
        stock: '0',
        code: ''
      }
    })
    this.setData({
      skuEnabled: true,
      specChoice: 'multi',
      skuSpecOrder: specOrder,
      skuRows,
      skuRowErrors: []
    })
    this.updateTotalStockHint()
    this.syncSkuDisplayMode()
    wx.showToast({ title: `已生成 ${skuRows.length} 个型号，请填写库存`, icon: 'none' })
  },

  onSkuRowPriceInput(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (!Number.isFinite(index)) return
    const val = String(e.detail.value || '')
    const rows = (this.data.skuRows || []).slice()
    if (!rows[index]) return
    rows[index] = { ...rows[index], priceYuan: val }
    this.setData({ skuRows: rows })
    this.clearSkuRowErrors()
  },

  onSkuRowStockInput(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (!Number.isFinite(index)) return
    const val = String(e.detail.value || '')
    const rows = (this.data.skuRows || []).slice()
    if (!rows[index]) return
    rows[index] = { ...rows[index], stock: val }
    this.setData({ skuRows: rows })
    this.updateTotalStockHint()
    this.clearSkuRowErrors()
  },

  onSkuRowCodeInput(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (!Number.isFinite(index)) return
    const val = String(e.detail.value || '')
    const rows = (this.data.skuRows || []).slice()
    if (!rows[index]) return
    rows[index] = { ...rows[index], code: val }
    this.setData({ skuRows: rows })
  },

  async loadMerchantDetail() {
    // 云函数未部署时 call 会提示
    this.setData({ loadingDetail: true })
    try {
      if (this.data.mode === 'service') {
        const res = await call(
          'service',
          {
            action: 'merchantGet',
            merchantId: this.data.merchantId,
            serviceId: this.data.serviceId
          },
          { loading: false, showError: true }
        )
        if (!res || res.code !== 0) return
        const d = res.data || {}
        const sched = parseTemplateToSchedule(d.timeTemplate)
        this.setData({
          name: d.name || '',
          subtitle: d.subtitle || '',
          priceYuan: fenToYuan(d.price || 0),
          priceUnit: String(d.priceUnit || '次'),
          duration: String(d.duration != null ? d.duration : 60),
          providerIntro: String(d.providerIntro || ''),
          description: String(d.descriptionPlain || ''),
          images: Array.isArray(d.images) ? d.images : [],
          selectedWeekDays: sched.selectedWeekDays,
          slotRows: sched.slotRows
        })
      } else {
        const res = await call(
          'product',
          {
            action: 'merchantGet',
            merchantId: this.data.merchantId,
            productId: this.data.productId
          },
          { loading: false, showError: true }
        )
        if (!res || res.code !== 0) return
        const d = res.data || {}
        const hasSkuMatrix = String(d.skuMode || 'none') === 'matrix'
        const skuRowsFromApi = Array.isArray(d.skus)
          ? d.skus.map((row) => ({
            specs: Array.isArray(row.specs) ? row.specs : [],
            priceYuan: fenToYuan(row.priceFen != null ? row.priceFen : 0),
            stock: String(row.stock != null ? row.stock : 0),
            code: String(row.code || '')
          }))
          : []
        this.setData(
          {
            name: d.name || '',
            subtitle: d.subtitle || '',
            priceYuan: fenToYuan(d.price || 0),
            stock: String(d.stock != null ? d.stock : 0),
            pickupPoint: String(d.pickupPoint || '到店自提'),
            description: String(d.descriptionPlain || ''),
            images: Array.isArray(d.images) ? d.images : [],
            skuEnabled: hasSkuMatrix,
            specChoice: hasSkuMatrix ? 'multi' : 'none',
            skuSpecOrder: Array.isArray(d.skuSpecOrder) ? d.skuSpecOrder : [],
            selectedTemplateIds: Array.isArray(d.skuTemplateIds) ? d.skuTemplateIds : [],
            skuRows: skuRowsFromApi,
            categoryIndex: categoryIndexForPhysicalPicker(d.categoryId),
            skuRowErrors: []
          },
          () => {
            this.updateTotalStockHint()
            this.syncSkuDisplayMode()
          }
        )
      }
    } finally {
      this.setData({ loadingDetail: false })
    }
  },

  onModeTap(e) {
    if (this.data.editMode) return
    const mode = String(e.currentTarget.dataset.mode || 'product')
    if (mode === this.data.mode) return
    const next = { mode, categorySheetVisible: false }
    const phys = this.data.productCategoryOptions || PRODUCT_CATEGORY_OPTIONS_PHYSICAL
    const physMax = Math.max(0, phys.length - 1)
    if (mode === 'service') {
      next.selectedWeekDays = [1, 2, 3, 4, 5, 6, 7]
      next.slotRows = [
        { start: '09:00', end: '12:00', maxBookings: '1' },
        { start: '14:00', end: '18:00', maxBookings: '1' }
      ]
    } else {
      const ci = Math.min(Math.max(0, Number(this.data.categoryIndex) || 0), physMax)
      next.categoryIndex = ci
    }
    this.setData(next)
    this.applyNavTitle(mode, false)
  },

  onWeekDayTap(e) {
    const v = Number(e.currentTarget.dataset.v)
    if (!v) return
    let days = this.data.selectedWeekDays.slice()
    const idx = days.indexOf(v)
    if (idx >= 0) {
      if (days.length <= 1) {
        wx.showToast({ title: '至少保留一天可预约', icon: 'none' })
        return
      }
      days.splice(idx, 1)
    } else {
      days.push(v)
      days.sort((a, b) => a - b)
    }
    this.setData({ selectedWeekDays: days })
  },

  onSlotFieldInput(e) {
    const i = Number(e.currentTarget.dataset.index)
    const field = String(e.currentTarget.dataset.field || '')
    const val = String(e.detail.value || '')
    if (!Number.isFinite(i) || !field) return
    const rows = this.data.slotRows.slice()
    if (!rows[i]) return
    if (field === 'maxBookings') {
      rows[i] = { ...rows[i], [field]: val.replace(/[^\d]/g, '') }
    } else {
      rows[i] = { ...rows[i], [field]: val }
    }
    this.setData({ slotRows: rows })
  },

  onAddSlot() {
    const rows = this.data.slotRows.concat([{ start: '', end: '', maxBookings: '1' }])
    this.setData({ slotRows: rows })
  },

  onRemoveSlot(e) {
    const i = Number(e.currentTarget.dataset.index)
    if (!Number.isFinite(i) || this.data.slotRows.length <= 1) return
    const rows = this.data.slotRows.filter((_, j) => j !== i)
    this.setData({ slotRows: rows })
  },

  onNameInput(e) {
    this.setData({ name: String(e.detail.value || '') })
  },
  onSubtitleInput(e) {
    this.setData({ subtitle: String(e.detail.value || '') })
  },
  onPriceInput(e) {
    this.setData({ priceYuan: String(e.detail.value || '') })
  },
  onStockInput(e) {
    this.setData({ stock: String(e.detail.value || '') })
  },
  onPickupInput(e) {
    this.setData({ pickupPoint: String(e.detail.value || '') })
  },
  onDescInput(e) {
    this.setData({ description: String(e.detail.value || '') })
  },
  onPriceUnitInput(e) {
    this.setData({ priceUnit: String(e.detail.value || '') })
  },
  onDurationInput(e) {
    this.setData({ duration: String(e.detail.value || '') })
  },
  onProviderIntroInput(e) {
    this.setData({ providerIntro: String(e.detail.value || '') })
  },

  onChooseImages() {
    const remain = 9 - this.data.images.length
    if (remain <= 0) return
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: (res) => {
        const paths = (res.tempFiles || []).map((f) => f.tempFilePath)
        const next = this.data.images.concat(paths).slice(0, 9)
        this.setData({ images: next })
      }
    })
  },

  onRemoveImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (!Number.isFinite(index)) return
    const images = this.data.images.filter((_, i) => i !== index)
    this.setData({ images })
  },

  async onSubmit() {
    if (this.data.submitting || this.data.loadingDetail) return
    const name = String(this.data.name || '').trim()
    if (name.length < 2) {
      wx.showToast({ title: '名称至少2个字', icon: 'none' })
      return
    }
    const priceFen = yuanToFen(this.data.priceYuan)
    if (!priceFen) {
      wx.showToast({ title: '请填写有效价格', icon: 'none' })
      return
    }
    const imageList = (this.data.images || [])
      .map((x) => String(x == null ? '' : x).trim())
      .filter(Boolean)
    if (!imageList.length) {
      wx.showToast({ title: '请上传至少一张图', icon: 'none' })
      return
    }
    if (this.data.mode === 'product' && this.data.skuEnabled) {
      const rows = this.data.skuRows || []
      if (rows.length === 0) {
        wx.showToast({ title: '请先完成「规格/套餐设置」并填写各型号', icon: 'none' })
        return
      }
      const errs = this.computeSkuRowErrors(rows)
      if (errs.some(Boolean)) {
        this.setData({ skuRowErrors: errs })
        wx.showToast({ title: '请补全标红行的库存（可填 0）', icon: 'none' })
        if (!this.data.specSheetVisible) {
          this.setData({ specSheetVisible: true })
        }
        return
      }
      this.setData({ skuRowErrors: [] })
    }
    if (this.data.mode === 'service') {
      const schedErr = validateServiceSchedule(this.data.selectedWeekDays, this.data.slotRows)
      if (schedErr) {
        wx.showToast({ title: schedErr, icon: 'none' })
        return
      }
    }
    if (!wx.cloud) {
      wx.showToast({ title: '请使用支持云开发的基础库', icon: 'none' })
      return
    }

    const merchantId = String(this.data.merchantId || '').trim()
    if (!merchantId) {
      wx.showToast({ title: '缺少商户ID', icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    wx.showLoading({ title: '压缩并上传...', mask: true })
    try {
      const fileIDs = await resolveImageFileIds(merchantId, imageList)
      wx.showLoading({ title: '提交中...', mask: true })

      const common = {
        merchantId,
        name,
        subtitle: String(this.data.subtitle || '').trim(),
        description: String(this.data.description || '').trim(),
        images: fileIDs,
        priceFen
      }

      let res
      if (this.data.mode === 'service') {
        const duration = Math.max(15, Math.floor(Number(this.data.duration) || 60))
        const priceUnit = String(this.data.priceUnit || '次').trim() || '次'
        const providerIntro = String(this.data.providerIntro || '').trim()
        const timeTemplate = buildTimeTemplate(this.data.selectedWeekDays, this.data.slotRows)
        const payload = {
          ...common,
          priceUnit,
          duration,
          providerIntro,
          timeTemplate,
          categoryId: SERVICE_CATEGORY_ID
        }
        if (this.data.editMode) {
          payload.action = 'merchantUpdate'
          payload.serviceId = this.data.serviceId
        } else {
          payload.action = 'merchantCreate'
        }
        res = await call('service', payload, { loading: false, showError: false })
      } else {
        const pickupPoint = String(this.data.pickupPoint || '').trim()
        const opts = this.data.productCategoryOptions || PRODUCT_CATEGORY_OPTIONS_PHYSICAL
        const ci = Math.min(Math.max(0, Number(this.data.categoryIndex) || 0), opts.length - 1)
        const payload = {
          ...common,
          pickupPoint,
          categoryId: opts[ci].id
        }
        if (this.data.skuEnabled) {
          const rows = this.data.skuRows || []
          const skuSpecOrder = this.data.skuSpecOrder || []
          payload.skuMode = 'matrix'
          payload.skuSpecOrder = skuSpecOrder
          payload.skuTemplateIds = (this.data.selectedTemplateIds || []).map((x) => String(x))
          payload.skus = rows.map((row) => ({
            specs: row.specs || [],
            priceFen: yuanToFen(String(row.priceYuan != null ? row.priceYuan : this.data.priceYuan)),
            stock: Math.max(0, Math.floor(Number(row.stock) || 0)),
            code: String(row.code || '').trim()
          }))
          const sumStock = payload.skus.reduce((s, r) => s + (r.stock || 0), 0)
          payload.stock = sumStock
        } else {
          payload.skuMode = 'none'
          payload.skus = []
          payload.skuSpecOrder = []
          payload.skuTemplateIds = []
          payload.stock = Math.max(0, Math.floor(Number(this.data.stock) || 0))
        }
        if (this.data.editMode) {
          payload.action = 'merchantUpdate'
          payload.productId = this.data.productId
        } else {
          payload.action = 'merchantCreate'
        }
        res = await call('product', payload, { loading: false, showError: false })
      }

      if (!res) {
        showSaveFailModal(
          '保存失败',
          '无法连接云端：请检查网络、微信云开发是否正常，或云函数 product/service 是否已上传部署。'
        )
        return
      }
      if (res.code !== 0) {
        showSaveFailModal('保存失败', res.message || `错误码 ${res.code}`)
        return
      }

      const app = getApp()
      if (app.globalData) {
        app.globalData.merchantGoodsListDirty = true
      }
      wx.showToast({ title: this.data.editMode ? '保存成功' : '发布成功', icon: 'success' })
      setTimeout(() => {
        wx.navigateBack({ delta: 1 })
      }, 400)
    } catch (err) {
      console.error('[goods-edit] submit', err)
      wx.showModal({
        title: '图片上传失败',
        content: formatUploadError(err),
        showCancel: false,
        confirmText: '知道了'
      })
    } finally {
      wx.hideLoading()
      this.setData({ submitting: false })
    }
  }
})
