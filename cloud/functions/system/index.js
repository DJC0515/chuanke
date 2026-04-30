const cloud = require('wx-server-sdk')
const { canOpenidManageMerchant } = require('./merchantAccess')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

/** 是否为管理员账号（users.role === 'admin'） */
async function isOpenidAdmin(openid) {
  if (!openid) return false
  const uRes = await db.collection('users').where({ _openid: openid }).limit(1).get().catch(() => null)
  const u = uRes && uRes.data && uRes.data[0]
  return String(u && u.role ? u.role : '') === 'admin'
}

/** 云函数侧校验管理员，非管理员返回 fail 响应 */
async function assertOpenidIsAdmin(openid) {
  if (!openid) return fail(401, '未登录')
  if (!(await isOpenidAdmin(openid))) return fail(403, '无权操作，需管理员权限')
  return null
}

function normalizeText(value, maxLen = 500) {
  const text = String(value == null ? '' : value).trim()
  return text.length > maxLen ? text.slice(0, maxLen) : text
}

function normalizeBool(value, defaultValue = false) {
  if (typeof value === 'boolean') return value
  if (value == null) return defaultValue
  if (typeof value === 'number') return value !== 0
  const text = String(value).trim().toLowerCase()
  if (text === 'true' || text === '1') return true
  if (text === 'false' || text === '0') return false
  return defaultValue
}

function normalizePriority(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  if (n > 1000000) return 1000000
  if (n < -1000000) return -1000000
  return Math.trunc(n)
}

function normalizeMerchantId(raw) {
  const merchantId = normalizeText(raw, 64)
  if (!merchantId) return ''
  if (!/^[a-zA-Z0-9_-]+$/.test(merchantId)) return ''
  return merchantId
}

function parseTime(value) {
  if (!value) return null
  const t = new Date(String(value)).getTime()
  return Number.isFinite(t) ? t : null
}

function normalizeNoticeItem(item, index) {
  if (typeof item === 'string') {
    const text = normalizeText(item, 500)
    if (!text) return null
    return {
      id: `notice_${index + 1}`,
      text,
      tag: '',
      priority: 0,
      publishTime: '',
      startTime: '',
      endTime: '',
      enabled: true,
      order: index
    }
  }
  if (!item || typeof item !== 'object') return null
  const text = normalizeText(item.text || item.noticeText || '', 500)
  if (!text) return null
  const id = normalizeText(item.id || `notice_${index + 1}`, 64)
  const startTime = normalizeText(item.startTime || '', 32)
  const endTime = normalizeText(item.endTime || '', 32)
  const startTs = parseTime(startTime)
  const endTs = parseTime(endTime)
  if (startTime && !startTs) return null
  if (endTime && !endTs) return null
  if (startTs && endTs && startTs > endTs) return null
  const tagRaw = normalizeText(item.tag || '', 10)
  const tag = ['紧急', '活动', '通知'].includes(tagRaw) ? tagRaw : ''
  return {
    id: id || `notice_${index + 1}`,
    text,
    tag,
    priority: normalizePriority(item.priority),
    publishTime: normalizeText(item.publishTime || '', 32),
    startTime,
    endTime,
    enabled: normalizeBool(item.enabled, true),
    order: Number(item.order || index)
  }
}

function normalizeNoticeList(data) {
  const list = Array.isArray(data?.notices) ? data.notices : []
  const now = Date.now()
  const cleaned = list
    .map((item, index) => normalizeNoticeItem(item, index))
    .filter((item) => !!item)
    .filter((item) => {
      if (!item.enabled) return false
      const startTime = parseTime(item.startTime)
      const endTime = parseTime(item.endTime)
      if (startTime && now < startTime) return false
      if (endTime && now > endTime) return false
      return true
    })
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority
      return a.order - b.order
    })
    .slice(0, 20)
  if (cleaned.length > 0) return cleaned
  const fallback = String(data?.noticeText || '').trim()
  return fallback
    ? [{
      id: 'legacy_notice',
      text: fallback,
      tag: '',
      priority: 0,
      publishTime: '',
      startTime: '',
      endTime: '',
      enabled: true,
      order: 0
    }]
    : []
}

function normalizeNoticeListForAdmin(data) {
  const list = Array.isArray(data?.notices) ? data.notices : []
  const cleaned = list
    .map((item, index) => normalizeNoticeItem(item, index))
    .filter((item) => !!item)
    .slice(0, 100)
  if (cleaned.length > 0) return cleaned
  const fallback = String(data?.noticeText || '').trim()
  if (!fallback) return []
  return [{
    id: 'legacy_notice',
    text: fallback,
    tag: '',
    priority: 0,
    publishTime: '',
    startTime: '',
    endTime: '',
    enabled: true,
    order: 0
  }]
}

async function getDocOrNull(docId) {
  const res = await db.collection('system_settings').doc(docId).get().catch(() => null)
  return res && res.data ? res.data : null
}

function buildNoticePayload(data) {
  const enabled = data ? Boolean(data.enabled) : false
  const noticeItems = normalizeNoticeList(data)
  const notices = noticeItems.map((item) => item.text)
  const noticeText = notices.join('\n')
  return {
    enabled,
    noticeItems,
    notices,
    noticeText,
    source: data ? 'cloud' : 'default'
  }
}

function buildNoticeAdminPayload(data) {
  const enabled = data ? Boolean(data.enabled) : false
  const noticeItems = normalizeNoticeListForAdmin(data)
  const notices = noticeItems.map((item) => item.text)
  const noticeText = notices.join('\n')
  return {
    enabled,
    noticeItems,
    notices,
    noticeText,
    source: data ? 'cloud' : 'default'
  }
}

function buildWritableNoticeItem(item, index) {
  const normalized = normalizeNoticeItem(item, index)
  if (!normalized) return null
  return {
    id: normalized.id,
    text: normalized.text,
    tag: normalized.tag,
    priority: Number(normalized.priority || 0),
    publishTime: normalized.publishTime,
    startTime: normalized.startTime,
    endTime: normalized.endTime,
    enabled: normalized.enabled !== false,
    order: index
  }
}

function buildWritableNoticeList(event) {
  const source = Array.isArray(event?.noticeItems)
    ? event.noticeItems
    : (Array.isArray(event?.notices) ? event.notices : [])
  const cleaned = source
    .map((item, index) => buildWritableNoticeItem(item, index))
    .filter((item) => !!item)
    .slice(0, 100)
  if (cleaned.length > 0) return cleaned
  const fallback = String(event?.noticeText || '').trim()
  if (!fallback) return []
  return fallback
    .split('\n')
    .map((text) => text.trim())
    .filter((text) => !!text)
    .slice(0, 100)
    .map((text, index) => ({
      id: `notice_${index + 1}`,
      text,
      tag: '',
      priority: 0,
      publishTime: '',
      startTime: '',
      endTime: '',
      enabled: true,
      order: index
    }))
}

function validateWritableNoticeList(noticeItems) {
  const uniq = new Set()
  for (let i = 0; i < noticeItems.length; i += 1) {
    const item = noticeItems[i]
    const id = String(item.id || '')
    if (!id) return fail(422, `第 ${i + 1} 条公告缺少 id`)
    if (uniq.has(id)) return fail(422, `公告 id 重复：${id}`)
    uniq.add(id)
  }
  return null
}

async function saveNoticeConfig(docId, enabled, noticeItems) {
  const payload = {
    enabled: Boolean(enabled),
    notices: noticeItems,
    noticeText: noticeItems.map((item) => item.text).join('\n'),
    updateTime: db.serverDate()
  }
  await db.collection('system_settings').doc(docId).set({ data: payload })
  return payload
}

async function saveContactConfig(event) {
  const payload = {
    serviceHours: normalizeText(event?.serviceHours || '周一至周日 09:00-21:00', 100) || '周一至周日 09:00-21:00',
    supportWechat: normalizeText(event?.supportWechat || '待管理员配置', 80) || '待管理员配置',
    supportEmail: normalizeText(event?.supportEmail || '待管理员配置', 80) || '待管理员配置',
    updateTime: db.serverDate()
  }
  await db.collection('system_settings').doc('contact').set({ data: payload })
  return payload
}

function buildDefaultPayConfig() {
  return {
    payMode: 'mock',
    appId: '',
    serviceProviderMchId: '',
    merchantSerialNo: '',
    notifyUrl: '',
    apiV3Key: '',
    apiClientCertPath: '',
    apiClientKeyPath: '',
    platformCertPath: '',
    merchantApplyStatus: 'applying',
    onboardingNote: '服务商商户号申请中',
    defaultSettlementMode: 'manual_withdraw',
    subMerchantIdSource: 'merchant_field',
    subMerchantFieldName: 'wechatSubMchId',
    refundEnabled: false,
    profitSharingEnabled: false,
    transferEnabled: false,
    source: 'default'
  }
}

function normalizePayMode(value) {
  const t = normalizeText(value, 20).toLowerCase()
  return ['mock', 'live'].includes(t) ? t : 'mock'
}

function normalizeApplyStatus(value) {
  const t = normalizeText(value, 30).toLowerCase()
  return ['applying', 'approved', 'rejected', 'unknown'].includes(t) ? t : 'applying'
}

function normalizeSettlementMode(value) {
  const t = normalizeText(value, 30).toLowerCase()
  return ['manual_withdraw', 'auto_profit_sharing', 'manual_transfer'].includes(t) ? t : 'manual_withdraw'
}

function normalizeSubMerchantSource(value) {
  const t = normalizeText(value, 30).toLowerCase()
  return ['merchant_field', 'relation_field', 'system_default'].includes(t) ? t : 'merchant_field'
}

function buildPayConfigPayload(data) {
  const base = buildDefaultPayConfig()
  if (!data) return base
  const apiV3Key = normalizeText(data.apiV3Key || '', 128)
  const apiClientCertPath = normalizeText(data.apiClientCertPath || '', 512)
  const apiClientKeyPath = normalizeText(data.apiClientKeyPath || '', 512)
  const platformCertPath = normalizeText(data.platformCertPath || '', 512)
  return {
    payMode: normalizePayMode(data.payMode || base.payMode),
    appId: normalizeText(data.appId || '', 64),
    serviceProviderMchId: normalizeText(data.serviceProviderMchId || '', 64),
    merchantSerialNo: normalizeText(data.merchantSerialNo || '', 128),
    notifyUrl: normalizeText(data.notifyUrl || '', 512),
    apiV3Key,
    apiClientCertPath,
    apiClientKeyPath,
    platformCertPath,
    apiV3KeyConfigured: !!apiV3Key,
    apiClientCertConfigured: !!apiClientCertPath,
    apiClientKeyConfigured: !!apiClientKeyPath,
    platformCertConfigured: !!platformCertPath,
    merchantApplyStatus: normalizeApplyStatus(data.merchantApplyStatus || base.merchantApplyStatus),
    onboardingNote: normalizeText(data.onboardingNote || base.onboardingNote, 300),
    defaultSettlementMode: normalizeSettlementMode(data.defaultSettlementMode || base.defaultSettlementMode),
    subMerchantIdSource: normalizeSubMerchantSource(data.subMerchantIdSource || base.subMerchantIdSource),
    subMerchantFieldName: normalizeText(data.subMerchantFieldName || base.subMerchantFieldName, 64),
    refundEnabled: normalizeBool(data.refundEnabled, false),
    profitSharingEnabled: normalizeBool(data.profitSharingEnabled, false),
    transferEnabled: normalizeBool(data.transferEnabled, false),
    source: 'cloud'
  }
}

function buildPayReadiness(config) {
  const missing = []
  if (!config.serviceProviderMchId) missing.push('服务商商户号')
  if (!config.appId) missing.push('小程序 AppId')
  if (!config.notifyUrl) missing.push('支付通知地址')
  if (!config.merchantSerialNo) missing.push('商户证书序列号')
  if (!config.apiV3KeyConfigured) missing.push('APIv3 密钥')
  if (!config.apiClientCertConfigured) missing.push('商户 API 证书')
  if (!config.apiClientKeyConfigured) missing.push('商户 API 私钥')
  if (!config.platformCertConfigured) missing.push('微信支付平台证书')
  return {
    readyForJsapi: missing.length === 0 && config.payMode === 'live',
    missingItems: missing
  }
}

async function savePayConfig(event) {
  const base = buildPayConfigPayload(event)
  const payload = {
    ...base,
    updateTime: db.serverDate()
  }
  await db.collection('system_settings').doc('pay_config').set({ data: payload })
  return payload
}

async function ensureSettingsCollection() {
  await db.collection('system_settings').limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection('system_settings')
      return
    }
    throw new Error('system_settings 集合不存在，请先在云开发控制台创建')
  })
}

async function ensureBannersCollection() {
  await db.collection('banners').limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection('banners')
      return
    }
    throw new Error('banners 集合不存在，请先在云开发控制台创建')
  })
}

async function ensureSearchLogsCollection() {
  await db.collection('search_logs').limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection('search_logs')
      return
    }
    throw new Error('search_logs 集合不存在，请先在云开发控制台创建')
  })
}

function normalizeSearchScope(value) {
  const s = normalizeText(value, 20).toLowerCase()
  return ['all', 'product', 'service', 'shop'].includes(s) ? s : 'all'
}

function normalizeSearchKeyword(value) {
  const text = normalizeText(value, 60)
  return text.replace(/\s+/g, ' ').trim()
}

async function trackSearchKeyword(openid, event) {
  await ensureSearchLogsCollection()
  const keyword = normalizeSearchKeyword(event?.keyword)
  if (!keyword) return success({ tracked: false })
  const scope = normalizeSearchScope(event?.scope)
  const merchantId = normalizeMerchantId(event?.merchantId)
  await db.collection('search_logs').add({
    data: {
      keyword,
      scope,
      merchantId: merchantId || '',
      openid: String(openid || ''),
      createTime: db.serverDate()
    }
  }).catch(() => null)
  return success({ tracked: true })
}

async function getHotSearchKeywords(event) {
  await ensureSearchLogsCollection()
  const limit = Math.max(1, Math.min(12, Math.floor(Number(event?.limit || 8))))
  const days = Math.max(1, Math.min(30, Math.floor(Number(event?.days || 7))))
  const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000
  const scope = normalizeSearchScope(event?.scope)
  const match = {
    createTime: db.command.gte(new Date(sinceMs))
  }
  if (scope !== 'all') match.scope = scope

  try {
    const agg = await db.collection('search_logs')
      .aggregate()
      .match(match)
      .group({
        _id: '$keyword',
        count: db.command.aggregate.sum(1),
        lastTime: db.command.aggregate.max('$createTime')
      })
      .sort({ count: -1 })
      .limit(limit)
      .end()
    const rows = (agg && agg.list) ? agg.list : []
    const list = rows
      .map((r) => ({
        keyword: String(r && r._id != null ? r._id : '').trim(),
        count: Number(r && r.count != null ? r.count : 0)
      }))
      .filter((r) => !!r.keyword)
    return success({ list, days, scope })
  } catch (e) {
    console.warn('[system] getHotSearchKeywords aggregate failed', e && e.message)
    return success({ list: [], days, scope })
  }
}

function normalizeBannerSortValue(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.trunc(Math.min(1000000, Math.max(-1000000, n)))
}

function normalizeBannerTargetType(value) {
  const t = normalizeText(value, 24).toLowerCase() || 'none'
  const ok = ['none', 'product', 'service', 'shop', 'path', 'page']
  return ok.includes(t) ? t : 'none'
}

function buildBannerWritePayload(raw) {
  const startTime = normalizeText(raw.startTime, 40)
  const endTime = normalizeText(raw.endTime, 40)
  return {
    imageUrl: normalizeText(raw.imageUrl, 2048),
    title: normalizeText(raw.title, 80),
    subTitle: normalizeText(raw.subTitle, 120),
    targetType: normalizeBannerTargetType(raw.targetType),
    targetValue: normalizeText(raw.targetValue, 500),
    targetPath: normalizeText(raw.targetPath, 500),
    sortOrder: normalizeBannerSortValue(raw.sortOrder),
    enabled: normalizeBool(raw.enabled, true),
    startTime: startTime || '',
    endTime: endTime || ''
  }
}

function validateBannerWritePayload(p) {
  if (!p.imageUrl) return fail(422, '图片地址不能为空')
  return null
}

/** 与后台列表一致：仅明确为 false 时视为下架，缺省字段视为上架 */
function isBannerRowEnabledForPublic(row) {
  return row && row.enabled !== false
}

/** 解析轮播生效时间（兼容 iOS 对「2026-04-01 12:00」类字符串的解析差异） */
function parseBannerTimeMs(v) {
  if (v == null || v === '') return null
  const s = String(v).trim()
  const normalized = s.includes('T') ? s : s.replace(/-/g, '/')
  const t = new Date(normalized).getTime()
  return Number.isFinite(t) ? t : null
}

function isBannerWithinTimeWindow(row, nowMs) {
  const st = parseBannerTimeMs(row.startTime)
  const et = parseBannerTimeMs(row.endTime)
  if (st != null && nowMs < st) return false
  if (et != null && nowMs > et) return false
  return true
}

/** 用户端首页轮播列表（无需管理员权限） */
async function buildHomeBannersPublicList() {
  const nowMs = Date.now()
  const res = await db.collection('banners').limit(100).get().catch(() => ({ data: [] }))
  const rows = Array.isArray(res.data) ? res.data : []
  const filtered = rows
    .filter((row) => isBannerRowEnabledForPublic(row))
    .filter((row) => isBannerWithinTimeWindow(row, nowMs))
    .sort((a, b) => {
      const sa = Number(a.sortOrder)
      const sb = Number(b.sortOrder)
      const na = Number.isFinite(sa) ? sa : 0
      const nb = Number.isFinite(sb) ? sb : 0
      return na - nb
    })
    .slice(0, 30)
  const list = filtered
    .map((doc) => ({
      id: doc._id,
      imageUrl: String(doc.imageUrl || '').trim(),
      title: String(doc.title || '').trim(),
      subTitle: String(doc.subTitle || '').trim(),
      targetType: String(doc.targetType || 'none').trim() || 'none',
      targetValue: String(doc.targetValue != null ? doc.targetValue : '').trim(),
      targetPath: String(doc.targetPath != null ? doc.targetPath : '').trim()
    }))
    .filter((item) => !!item.imageUrl)
  return { list }
}

exports.main = async (event) => {
  const action = String(event?.action || '')
  try {
    // 用户端首页轮播（与独立云函数 getHomeBanners 逻辑一致，便于只部署 system 的环境）
    if (action === 'getHomeBanners') {
      await ensureBannersCollection()
      return success(await buildHomeBannersPublicList())
    }

    // 搜索热词：用户端无需登录
    if (action === 'trackSearchKeyword') {
      const wxContext = cloud.getWXContext()
      return await trackSearchKeyword(String(wxContext.OPENID || ''), event)
    }
    if (action === 'getHotSearchKeywords') {
      return await getHotSearchKeywords(event)
    }

    // 首页轮播管理（独立集合 banners，仅管理员）
    if (action === 'adminListBanners' || action === 'adminUpsertBanner' || action === 'adminDeleteBanner') {
      await ensureBannersCollection()
      const wxContext = cloud.getWXContext()
      const gate = await assertOpenidIsAdmin(String(wxContext.OPENID || ''))
      if (gate) return gate

      if (action === 'adminListBanners') {
        const res = await db.collection('banners').get()
        const list = (res.data || [])
          .map((doc) => ({
            _id: doc._id,
            imageUrl: String(doc.imageUrl || ''),
            title: String(doc.title || ''),
            subTitle: String(doc.subTitle || ''),
            targetType: String(doc.targetType || 'none'),
            targetValue: String(doc.targetValue || ''),
            targetPath: String(doc.targetPath || ''),
            sortOrder: Number(doc.sortOrder) || 0,
            enabled: doc.enabled !== false,
            startTime: doc.startTime != null ? String(doc.startTime) : '',
            endTime: doc.endTime != null ? String(doc.endTime) : ''
          }))
          .sort((a, b) => a.sortOrder - b.sortOrder)
        return success({ list })
      }

      if (action === 'adminUpsertBanner') {
        const raw = (event && event.banner && typeof event.banner === 'object') ? event.banner : {}
        const payload = buildBannerWritePayload(raw)
        const err = validateBannerWritePayload(payload)
        if (err) return err
        const id = normalizeText(raw._id, 32)
        if (id) {
          await db.collection('banners').doc(id).update({
            data: {
              ...payload,
              updateTime: db.serverDate()
            }
          })
          return success({ id, updated: true })
        }
        const addRes = await db.collection('banners').add({
          data: {
            ...payload,
            createTime: db.serverDate(),
            updateTime: db.serverDate()
          }
        })
        return success({ id: addRes._id, created: true })
      }

      if (action === 'adminDeleteBanner') {
        const id = normalizeText(event.bannerId || event._id, 32)
        if (!id) return fail(422, '缺少 bannerId')
        await db.collection('banners').doc(id).remove()
        return success({ deleted: true, id })
      }
    }

    await ensureSettingsCollection()
    if (action === 'getContactConfig') {
      const docId = 'contact'
      const res = await db.collection('system_settings').doc(docId).get().catch(() => null)
      const data = res && res.data ? res.data : null

      if (!data) {
        return success({
          serviceHours: '周一至周日 09:00-21:00',
          supportWechat: '待管理员配置',
          supportEmail: '待管理员配置',
          source: 'default'
        })
      }

      return success({
        serviceHours: String(data.serviceHours || '周一至周日 09:00-21:00'),
        supportWechat: String(data.supportWechat || '待管理员配置'),
        supportEmail: String(data.supportEmail || '待管理员配置'),
        source: 'cloud'
      })
    }

    if (action === 'setContactConfig') {
      const wxContext = cloud.getWXContext()
      const gate = await assertOpenidIsAdmin(String(wxContext.OPENID || ''))
      if (gate) return gate
      const saved = await saveContactConfig(event)
      return success({
        saved: true,
        serviceHours: saved.serviceHours,
        supportWechat: saved.supportWechat,
        supportEmail: saved.supportEmail
      })
    }

    if (action === 'getPayConfig') {
      const wxContext = cloud.getWXContext()
      const gate = await assertOpenidIsAdmin(String(wxContext.OPENID || ''))
      if (gate) return gate
      const data = await getDocOrNull('pay_config')
      const payload = buildPayConfigPayload(data)
      return success({
        ...payload,
        readiness: buildPayReadiness(payload)
      })
    }

    if (action === 'setPayConfig') {
      const wxContext = cloud.getWXContext()
      const gate = await assertOpenidIsAdmin(String(wxContext.OPENID || ''))
      if (gate) return gate
      const saved = await savePayConfig(event)
      return success({
        saved: true,
        ...saved,
        readiness: buildPayReadiness(saved)
      })
    }

    if (action === 'getHomeNotice') {
      const data = await getDocOrNull('home_notice')
      return success(buildNoticePayload(data))
    }

    if (action === 'getHomeNoticeAdmin') {
      const wxContext = cloud.getWXContext()
      const gate = await assertOpenidIsAdmin(String(wxContext.OPENID || ''))
      if (gate) return gate
      const data = await getDocOrNull('home_notice')
      return success(buildNoticeAdminPayload(data))
    }

    if (action === 'getMerchantNotice') {
      const merchantId = normalizeMerchantId(event?.merchantId)
      if (!merchantId) return fail(422, 'merchantId 不能为空')
      const data = await getDocOrNull(`merchant_notice_${merchantId}`)
      return success(buildNoticePayload(data))
    }

    if (action === 'getMerchantNoticeAdmin') {
      const wxContext = cloud.getWXContext()
      const openid = String(wxContext.OPENID || '')
      if (!openid) return fail(401, '未登录')
      const merchantId = normalizeMerchantId(event?.merchantId)
      if (!merchantId) return fail(422, 'merchantId 不能为空')
      const admin = await isOpenidAdmin(openid)
      if (!admin && !(await canOpenidManageMerchant(db, openid, merchantId))) {
        return fail(403, '无权管理该商户公告')
      }
      const data = await getDocOrNull(`merchant_notice_${merchantId}`)
      return success(buildNoticeAdminPayload(data))
    }

    if (action === 'setHomeNotice') {
      const wxContext = cloud.getWXContext()
      const gate = await assertOpenidIsAdmin(String(wxContext.OPENID || ''))
      if (gate) return gate
      const enabled = normalizeBool(event?.enabled, true)
      const noticeItems = buildWritableNoticeList(event)
      const validationError = validateWritableNoticeList(noticeItems)
      if (validationError) return validationError
      const saved = await saveNoticeConfig('home_notice', enabled, noticeItems)
      return success({ saved: true, enabled: saved.enabled, count: saved.notices.length })
    }

    if (action === 'setMerchantNotice') {
      const wxContext = cloud.getWXContext()
      const openid = String(wxContext.OPENID || '')
      if (!openid) return fail(401, '未登录')
      const merchantId = normalizeMerchantId(event?.merchantId)
      if (!merchantId) return fail(422, 'merchantId 不能为空')
      const admin = await isOpenidAdmin(openid)
      if (!admin && !(await canOpenidManageMerchant(db, openid, merchantId))) {
        return fail(403, '无权管理该商户公告')
      }
      const enabled = normalizeBool(event?.enabled, true)
      const noticeItems = buildWritableNoticeList(event)
      const validationError = validateWritableNoticeList(noticeItems)
      if (validationError) return validationError
      const saved = await saveNoticeConfig(`merchant_notice_${merchantId}`, enabled, noticeItems)
      return success({ saved: true, merchantId, enabled: saved.enabled, count: saved.notices.length })
    }

    return fail(422, '无效的 action，支持 getContactConfig / setContactConfig / getPayConfig / setPayConfig / getHomeNotice / … / getHomeBanners / adminListBanners / adminUpsertBanner / adminDeleteBanner 等')
  } catch (error) {
    console.error('[system] 执行失败', error)
    return fail(500, `执行失败: ${error.message || '未知错误'}`)
  }
}
