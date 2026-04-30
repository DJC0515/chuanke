const cloud = require('wx-server-sdk')
const { canOpenidManageMerchant } = require('./merchantAccess')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

const LIST_PERF_SLOW_MS = Math.max(200, Number(process.env.LIST_PERF_SLOW_MS || 600))

function maskId(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (s.length <= 8) return s
  return `${s.slice(0, 4)}****${s.slice(-4)}`
}

function buildTraceMeta(event, wxContext, merchantId) {
  const requestId = String(
    event?.requestId ||
    event?._requestId ||
    event?.reqId ||
    event?.requestID ||
    ''
  ).trim()
  const traceId = requestId || `sf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  return {
    traceId,
    requestId: requestId || '',
    openidMasked: maskId(wxContext?.OPENID || ''),
    merchantId: String(merchantId || '').trim()
  }
}

function logListPerf(scene, startMs, traceMeta = {}, extra = {}) {
  const costMs = Math.max(0, Date.now() - Number(startMs || Date.now()))
  const payload = { scene, costMs, ...traceMeta, ...extra }
  if (costMs >= LIST_PERF_SLOW_MS) {
    console.warn('[perf][slow-list]', payload)
  } else {
    console.info('[perf][list]', payload)
  }
}

function isApprovedMerchantStatus(status) {
  return String(status || '').trim().toLowerCase() === 'approved'
}

/** 服务列表按「预约」筛选时兼容历史 cat_005 */
function serviceCategoryClause(categoryId) {
  const cid = String(categoryId || '').trim()
  if (!cid) return null
  if (cid === 'booking') return _.in(['booking', 'cat_005'])
  return cid
}

/** 云存储 fileID 转 HTTPS 临时链接，便于小程序 image 展示 */
function isCloudFileId(s) {
  return String(s || '').trim().startsWith('cloud://')
}

async function resolveCloudFileIdsToHttpsMap(fileIds) {
  const ids = [...new Set((fileIds || []).map((x) => String(x || '').trim()).filter(isCloudFileId))]
  if (ids.length === 0) return {}
  const map = {}
  const batchSize = 50
  try {
    for (let i = 0; i < ids.length; i += batchSize) {
      const chunk = ids.slice(i, i + batchSize)
      const res = await cloud.getTempFileURL({ fileList: chunk })
      const fileList = (res && res.fileList) || []
      fileList.forEach((f) => {
        if (f && f.fileID && f.tempFileURL) map[f.fileID] = f.tempFileURL
      })
    }
  } catch (e) {
    console.error('resolveCloudFileIdsToHttpsMap', e)
  }
  return map
}

function mapUrlWithHttps(original, idToHttps) {
  const u = String(original || '').trim()
  if (!u || !isCloudFileId(u)) return u
  return idToHttps[u] || u
}

function getDayOfWeek(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`)
  const day = d.getDay()
  return day === 0 ? 7 : day
}

function normalizeSlot(slot) {
  return { start: String(slot?.start || ''), end: String(slot?.end || '') }
}

function slotKey(start, end) {
  return `${String(start || '')}-${String(end || '')}`
}

const REAL_BOOKING_STATUS_FOR_COUNT = ['unpaid', 'pending_confirm', 'confirmed', 'completed']

async function loadServiceBookingCountMap(serviceIds) {
  const ids = [...new Set((serviceIds || []).map((x) => String(x || '').trim()).filter(Boolean))]
  if (!ids.length) return {}
  // 优先走聚合：一次查询返回多个服务的预约数，避免 N+1
  try {
    const aggRes = await db.collection('bookings')
      .aggregate()
      .match({
        serviceId: _.in(ids),
        status: _.in(REAL_BOOKING_STATUS_FOR_COUNT)
      })
      .group({
        _id: '$serviceId',
        total: _.sum(1)
      })
      .end()
    const rows = (aggRes && aggRes.list) ? aggRes.list : []
    const out = {}
    rows.forEach((r) => {
      const sid = String(r && r._id != null ? r._id : '').trim()
      if (!sid) return
      out[sid] = Number(r.total || 0)
    })
    // 对未命中的 id 补 0
    ids.forEach((sid) => {
      if (out[sid] == null) out[sid] = 0
    })
    return out
  } catch (e) {
    // 降级：聚合不可用/权限限制时再退回逐个 count
    const pairs = await Promise.all(ids.map(async (sid) => {
      const countRes = await db.collection('bookings').where({
        serviceId: sid,
        status: _.in(REAL_BOOKING_STATUS_FOR_COUNT)
      }).count().catch(() => ({ total: 0 }))
      return [sid, Number(countRes.total || 0)]
    }))
    return pairs.reduce((acc, pair) => {
      acc[pair[0]] = pair[1]
      return acc
    }, {})
  }
}

async function loadServiceDateSlotBookedCountMap(serviceId, date) {
  const sid = String(serviceId || '').trim()
  const d = String(date || '').trim()
  if (!sid || !d) return {}
  const out = {}
  const pageSize = 200
  let skip = 0
  while (true) {
    const res = await db.collection('bookings').where({
      serviceId: sid,
      bookingDate: d,
      status: _.in(['unpaid', 'pending_confirm', 'confirmed', 'pending_completion'])
    }).field({
      bookingSlot: true
    }).skip(skip).limit(pageSize).get().catch(() => ({ data: [] }))
    const rows = (res && res.data) || []
    rows.forEach((row) => {
      const slot = row && row.bookingSlot ? row.bookingSlot : {}
      const key = slotKey(slot.start, slot.end)
      if (!key || key === '-') return
      out[key] = Number(out[key] || 0) + 1
    })
    if (rows.length < pageSize) break
    skip += rows.length
  }
  return out
}

async function loadApprovedMerchantMapByIds(merchantIds) {
  const ids = [...new Set((merchantIds || []).map((x) => String(x || '').trim()).filter(Boolean))]
  if (!ids.length) return {}
  const merchantRes = await db.collection('merchants').where({
    _id: _.in(ids)
  }).field({
    _id: true,
    name: true,
    isCertified: true,
    status: true
  }).get().catch(() => ({ data: [] }))
  return (merchantRes.data || []).reduce((acc, cur) => {
    acc[cur._id] = cur
    return acc
  }, {})
}

function normalizeMaxBookings(v) {
  const n = Math.floor(Number(v || 0))
  return Number.isFinite(n) && n > 0 ? n : 1
}

function resolveSlotMaxBookings(slotLike) {
  const s = slotLike || {}
  return normalizeMaxBookings(
    s.maxBookings != null ? s.maxBookings : (
      s.maxBooking != null ? s.maxBooking : (
        s.capacity != null ? s.capacity : (
          s.quota != null ? s.quota : (
            s.limit != null ? s.limit : 1
          )
        )
      )
    )
  )
}

function normalizeTimeTemplate(rawTemplate) {
  const arr = Array.isArray(rawTemplate) ? rawTemplate : []
  const out = arr.map((t) => {
    const days = Array.isArray(t?.dayOfWeek)
      ? t.dayOfWeek.map((d) => Number(d)).filter((d) => d >= 1 && d <= 7)
      : []
    const slots = Array.isArray(t?.slots)
      ? t.slots.map((s) => {
        const ns = normalizeSlot(s)
        return {
          start: ns.start,
          end: ns.end,
          maxBookings: resolveSlotMaxBookings(s)
        }
      }).filter((s) => s.start && s.end)
      : []
    if (!days.length || !slots.length) return null
    return {
      dayOfWeek: [...new Set(days)].sort((a, b) => a - b),
      slots
    }
  }).filter(Boolean)
  return out
}

/** 将库内 <p>…</p> 描述还原为编辑框纯文本 */
function stripHtmlDescriptionToPlain(stored) {
  const s = String(stored || '').trim()
  const m = s.match(/^<p>([\s\S]*)<\/p>$/i)
  return m ? m[1] : s.replace(/<[^>]+>/g, '')
}

/**
 * 校验当前用户是否可为该商户发布服务（店主 / user_shop_relations / 兼容演示 users.role=merchant）
 */
async function assertMerchantCanWrite(openid, merchantId) {
  const mid = String(merchantId || '').trim()
  if (!mid) return { ok: false, response: fail(422, 'merchantId 不能为空') }
  const mDoc = await db.collection('merchants').doc(mid).get().catch(() => null)
  const m = mDoc && mDoc.data
  if (!m) return { ok: false, response: fail(404, '商户不存在') }
  const ok = await canOpenidManageMerchant(db, openid, mid)
  if (!ok) return { ok: false, response: fail(403, '无权发布，需商户账号或已绑定店铺') }
  return { ok: true }
}

exports.main = async (event) => {
  const action = String(event?.action || '')

  if (action === 'getList') {
    const perfStartMs = Date.now()
    const wxContext = cloud.getWXContext()
    const page = Math.max(1, Number(event.page || 1))
    const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
    const keyword = String(event.keyword || '').trim()
    const categoryId = String(event.categoryId || '').trim()
    const merchantId = String(event.merchantId || '').trim()
    const traceMeta = buildTraceMeta(event, wxContext, merchantId)
    let fixedMerchantProfile = null
    if (merchantId) {
      const merchantDoc = await db.collection('merchants').doc(merchantId).get().catch(() => null)
      const merchant = merchantDoc && merchantDoc.data
      if (!merchant || !isApprovedMerchantStatus(merchant.status)) {
        return success({ list: [], total: 0, page, pageSize, hasMore: false })
      }
      fixedMerchantProfile = {
        _id: merchant._id || merchantId,
        name: merchant.name || '未知店铺',
        isCertified: !!merchant.isCertified,
        status: merchant.status || ''
      }
    }

    const sort = String(event.sort || '').trim()

    const where = { status: 'on' }
    const catClause = serviceCategoryClause(categoryId)
    if (catClause != null) where.categoryId = catClause
    if (merchantId) where.merchantId = merchantId
    if (keyword) {
      where.name = db.RegExp({ regexp: keyword, options: 'i' })
    }

    let orderField = 'createTime'
    let orderDirection = 'desc'
    if (sort === 'sales') {
      orderField = 'bookingCount'
      orderDirection = 'desc'
    } else if (sort === 'rating') {
      orderField = 'rating'
      orderDirection = 'desc'
    } else if (sort === 'price_asc') {
      orderField = 'price'
      orderDirection = 'asc'
    } else if (sort === 'price_desc') {
      orderField = 'price'
      orderDirection = 'desc'
    }

    const skip = (page - 1) * pageSize
    let list = []
    let total = 0
    let hasMore = false
    if (fixedMerchantProfile) {
      const query = db.collection('services').where(where)
      const countRes = await query.count()
      total = countRes.total || 0
      const listRes = await query
        .orderBy(orderField, orderDirection)
        .skip(skip)
        .limit(pageSize)
        .field({
          _id: true,
          name: true,
          subtitle: true,
          coverImage: true,
          price: true,
          priceUnit: true,
          bookingCount: true,
          rating: true,
          reviewCount: true,
          merchantId: true
        })
        .get()
      const rawList = listRes.data || []
      list = rawList.map((item) => {
        return {
          _id: item._id,
          name: item.name || '',
          subtitle: item.subtitle || '',
          coverImage: item.coverImage || '',
          price: Number(item.price || 0),
          priceUnit: item.priceUnit || '次',
          bookingCount: Number(item.bookingCount || 0),
          rating: Number(item.rating || 0),
          reviewCount: Number(item.reviewCount || 0),
          merchantName: fixedMerchantProfile.name || '未知店铺',
          isCertified: !!fixedMerchantProfile.isCertified
        }
      })
      hasMore = skip + list.length < total
    } else {
      const query = db.collection('services').where(where)
      const countRes = await query.count()
      total = countRes.total || 0
      // 降低超量抓取：从 3 倍降到 ~1.5 倍，减少无效 DB 读取
      const overFetch = Math.max(pageSize + 8, Math.ceil(pageSize * 1.5))
      let rawSkip = skip
      let rawHasMore = true
      let attempts = 0
      const merged = []
      while (merged.length < pageSize && rawHasMore && attempts < 3) {
        attempts += 1
        const listRes = await query
          .orderBy(orderField, orderDirection)
          .skip(rawSkip)
          .limit(overFetch)
          .field({
            _id: true,
            name: true,
            subtitle: true,
            coverImage: true,
            price: true,
            priceUnit: true,
            bookingCount: true,
            rating: true,
            reviewCount: true,
            merchantId: true
          })
          .get()
        const rawList = listRes.data || []
        rawSkip += rawList.length
        rawHasMore = rawList.length === overFetch
        if (!rawList.length) break
        const merchantMap = await loadApprovedMerchantMapByIds(rawList.map((item) => item.merchantId))
        rawList.forEach((item) => {
          const m = merchantMap[item.merchantId] || null
          if (!m || !isApprovedMerchantStatus(m.status)) return
          merged.push({
            _id: item._id,
            name: item.name || '',
            subtitle: item.subtitle || '',
            coverImage: item.coverImage || '',
            price: Number(item.price || 0),
            priceUnit: item.priceUnit || '次',
            bookingCount: Number(item.bookingCount || 0),
            rating: Number(item.rating || 0),
            reviewCount: Number(item.reviewCount || 0),
            merchantName: m.name || '未知店铺',
            isCertified: !!m.isCertified
          })
        })
      }
      list = merged.slice(0, pageSize)
      hasMore = merged.length > pageSize ? true : rawHasMore
    }

    const coverIds = list.map((row) => row.coverImage).filter(Boolean)
    const coverMap = await resolveCloudFileIdsToHttpsMap(coverIds)
    list = list.map((row) => ({
      ...row,
      coverImage: mapUrlWithHttps(row.coverImage, coverMap)
    }))

    logListPerf('service.getList', perfStartMs, traceMeta, {
      page,
      pageSize,
      merchantScoped: !!merchantId,
      keyword: keyword ? 'Y' : 'N',
      sort: orderField,
      total,
      rows: list.length,
      hasMore
    })

    return success({
      list,
      total,
      page,
      pageSize,
      hasMore
    })
  }

  if (action === 'getDetail') {
    const serviceId = String(event.serviceId || '')
    if (!serviceId) return fail(422, 'serviceId 不能为空')

    const detailRes = await db.collection('services').doc(serviceId).get().catch(() => null)
    const detail = detailRes && detailRes.data ? detailRes.data : null
    if (!detail) return fail(404, '服务不存在')
    if (detail.status !== 'on') return fail(2001, '服务已下架')

    let merchant = {}
    if (detail.merchantId) {
      const merchantRes = await db.collection('merchants').doc(detail.merchantId).get().catch(() => null)
      merchant = merchantRes && merchantRes.data ? merchantRes.data : {}
    }
    if (!merchant || !isApprovedMerchantStatus(merchant.status)) return fail(404, '店铺已停用')

    const rawImages = Array.isArray(detail.images) ? detail.images : []
    const detailUrlMap = await resolveCloudFileIdsToHttpsMap([
      detail.coverImage,
      ...rawImages,
      merchant.logo
    ])
    const imagesResolved = rawImages.map((u) => mapUrlWithHttps(u, detailUrlMap))
    const coverResolved = mapUrlWithHttps(detail.coverImage || '', detailUrlMap)
    const merchantLogoResolved = mapUrlWithHttps(merchant.logo || '', detailUrlMap)

    const normalizedTimeTemplate = normalizeTimeTemplate(detail.timeTemplate || [])
    const detailBookingCountMap = await loadServiceBookingCountMap([detail._id])
    const realDetailBookingCount = Number(detailBookingCountMap[detail._id] || 0)
    return success({
      _id: detail._id,
      merchantId: detail.merchantId || '',
      categoryId: detail.categoryId || '',
      name: detail.name || '',
      subtitle: detail.subtitle || '',
      coverImage: coverResolved,
      images: imagesResolved,
      description: detail.description || '',
      providerIntro: detail.providerIntro || '',
      price: Number(detail.price || 0),
      priceUnit: detail.priceUnit || '次',
      duration: Number(detail.duration || 0),
      timeTemplate: normalizedTimeTemplate,
      status: detail.status || '',
      bookingCount: Math.max(realDetailBookingCount, Number(detail.bookingCount || 0)),
      rating: Number(detail.rating || 0),
      reviewCount: Number(detail.reviewCount || 0),
      createTime: detail.createTime || null,
      merchant: {
        _id: merchant._id || '',
        name: merchant.name || '未知店铺',
        logo: merchantLogoResolved,
        isCertified: !!merchant.isCertified
      }
    })
  }

  if (action === 'getAvailableSlots') {
    const serviceId = String(event.serviceId || '')
    const date = String(event.date || '')
    if (!serviceId || !date) return fail(422, 'serviceId 和 date 不能为空')

    const serviceRes = await db.collection('services').doc(serviceId).get().catch(() => null)
    const service = serviceRes && serviceRes.data ? serviceRes.data : null
    if (!service) return fail(404, '服务不存在')
    if (service.status !== 'on') return fail(2001, '服务已下架')

    const dayOfWeek = getDayOfWeek(date)
    const template = (service.timeTemplate || []).find((t) =>
      Array.isArray(t.dayOfWeek) && t.dayOfWeek.includes(dayOfWeek)
    )
    if (!template) {
      return success({ date, dayOfWeek, slots: [] })
    }

    const bookedCountMap = await loadServiceDateSlotBookedCountMap(serviceId, date)
    const slots = (template.slots || []).map((slot) => {
      const normalized = normalizeSlot(slot)
      const bookedCount = Number(bookedCountMap[slotKey(normalized.start, normalized.end)] || 0)
      const maxBookings = resolveSlotMaxBookings(slot)
      const available = bookedCount < maxBookings
      return {
        start: normalized.start,
        end: normalized.end,
        available,
        bookedCount,
        maxBookings
      }
    })

    return success({ date, dayOfWeek, slots })
  }

  /** 服务评价列表已迁移至 review 云函数 action=getServiceReviews */

  /** 商户发布新服务（写入 services，默认上架；未传时段则用工作日通用模板） */
  if (action === 'merchantCreate') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response

    const name = String(event.name || '').trim()
    const subtitle = String(event.subtitle || '').trim()
    const description = String(event.description || '').trim()
    const providerIntro = String(event.providerIntro || '').trim()
    const categoryId = String(event.categoryId || 'booking').trim()
    const priceFen = Math.max(0, Math.floor(Number(event.priceFen || 0)))
    const priceUnit = String(event.priceUnit || '次').trim() || '次'
    const duration = Math.max(15, Math.floor(Number(event.duration || 60)))
    const images = Array.isArray(event.images)
      ? event.images.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 9)
      : []
    if (!name || name.length < 2) return fail(422, '服务名称至少2个字')
    if (!priceFen) return fail(422, '请填写有效价格')
    if (images.length === 0) return fail(422, '请上传至少一张服务图')

    const coverImage = images[0]
    let timeTemplate = normalizeTimeTemplate(event.timeTemplate || [])
    if (timeTemplate.length === 0) {
      timeTemplate = [
        {
          dayOfWeek: [1, 2, 3, 4, 5, 6, 7],
          slots: [
            { start: '09:00', end: '12:00', maxBookings: 1 },
            { start: '14:00', end: '18:00', maxBookings: 1 }
          ]
        }
      ]
    }

    const safeDesc = description.replace(/</g, '＜').replace(/>/g, '＞')
    const now = db.serverDate()
    const doc = {
      merchantId,
      categoryId,
      name,
      subtitle: subtitle || name,
      coverImage,
      images,
      description: safeDesc ? `<p>${safeDesc}</p>` : `<p>${name}</p>`,
      providerIntro: providerIntro || '专业服务',
      price: priceFen,
      priceUnit,
      duration,
      timeTemplate,
      status: 'on',
      rejectReason: '',
      bookingCount: 0,
      rating: 5,
      reviewCount: 0,
      createTime: now,
      updateTime: now
    }
    const addRes = await db.collection('services').add({ data: doc })
    return success({ _id: addRes._id })
  }

  /** 商户上下架服务（需校验归属商户） */
  if (action === 'merchantSetStatus') {
    const merchantId = String(event.merchantId || '').trim()
    const serviceId = String(event.serviceId || '').trim()
    const nextStatus = String(event.nextStatus || '')
    if (!merchantId || !serviceId) return fail(422, 'merchantId 与 serviceId 不能为空')
    if (!['on', 'off'].includes(nextStatus)) return fail(422, 'nextStatus 无效')
    const docRes = await db.collection('services').doc(serviceId).get().catch(() => null)
    const doc = docRes && docRes.data ? docRes.data : null
    if (!doc) return fail(404, '服务不存在')
    if (String(doc.merchantId || '') !== merchantId) return fail(403, '无权操作该服务')
    await db.collection('services').doc(serviceId).update({
      data: {
        status: nextStatus,
        updateTime: db.serverDate()
      }
    })
    return success({ status: nextStatus })
  }

  /** 商户删除服务（不可逆，需校验归属与写权限） */
  if (action === 'merchantDelete') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const serviceId = String(event.serviceId || '').trim()
    if (!merchantId || !serviceId) return fail(422, 'merchantId 与 serviceId 不能为空')
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response
    const docRes = await db.collection('services').doc(serviceId).get().catch(() => null)
    const doc = docRes && docRes.data ? docRes.data : null
    if (!doc) return fail(404, '服务不存在')
    if (String(doc.merchantId || '') !== merchantId) return fail(403, '无权操作该服务')
    await db.collection('services').doc(serviceId).remove().catch(() => null)
    return success({ removed: true })
  }

  /** 商户拉取服务详情（含下架，用于编辑页） */
  if (action === 'merchantGet') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const serviceId = String(event.serviceId || '').trim()
    if (!merchantId || !serviceId) return fail(422, 'merchantId 与 serviceId 不能为空')
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response
    const docRes = await db.collection('services').doc(serviceId).get().catch(() => null)
    const doc = docRes && docRes.data ? docRes.data : null
    if (!doc) return fail(404, '服务不存在')
    if (String(doc.merchantId || '') !== merchantId) return fail(403, '无权操作该服务')
    const normalizedTimeTemplate = normalizeTimeTemplate(doc.timeTemplate || [])
    return success({
      _id: doc._id,
      merchantId: doc.merchantId || '',
      categoryId: doc.categoryId || '',
      name: doc.name || '',
      subtitle: doc.subtitle || '',
      coverImage: doc.coverImage || '',
      images: Array.isArray(doc.images) ? doc.images : [],
      descriptionPlain: stripHtmlDescriptionToPlain(doc.description || ''),
      providerIntro: doc.providerIntro || '',
      price: Number(doc.price || 0),
      priceUnit: doc.priceUnit || '次',
      duration: Number(doc.duration || 60),
      timeTemplate: normalizedTimeTemplate,
      status: doc.status || 'off'
    })
  }

  /** 商户更新服务信息 */
  if (action === 'merchantUpdate') {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')
    const merchantId = String(event.merchantId || '').trim()
    const serviceId = String(event.serviceId || '').trim()
    if (!merchantId || !serviceId) return fail(422, 'merchantId 与 serviceId 不能为空')
    const gate = await assertMerchantCanWrite(openid, merchantId)
    if (!gate.ok) return gate.response

    const docRes = await db.collection('services').doc(serviceId).get().catch(() => null)
    const existing = docRes && docRes.data ? docRes.data : null
    if (!existing) return fail(404, '服务不存在')
    if (String(existing.merchantId || '') !== merchantId) return fail(403, '无权操作该服务')

    const name = String(event.name || '').trim()
    const subtitle = String(event.subtitle || '').trim()
    const description = String(event.description || '').trim()
    const providerIntro = String(event.providerIntro || '').trim()
    const categoryId = String(event.categoryId || existing.categoryId || 'booking').trim()
    const priceFen = Math.max(0, Math.floor(Number(event.priceFen || 0)))
    const priceUnit = String(event.priceUnit || '次').trim() || '次'
    const duration = Math.max(15, Math.floor(Number(event.duration != null ? event.duration : existing.duration || 60)))
    const images = Array.isArray(event.images)
      ? event.images.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 9)
      : []
    if (!name || name.length < 2) return fail(422, '服务名称至少2个字')
    if (!priceFen) return fail(422, '请填写有效价格')
    if (images.length === 0) return fail(422, '请至少保留一张服务图')

    let timeTemplate = normalizeTimeTemplate(existing.timeTemplate || [])
    if (Array.isArray(event.timeTemplate) && event.timeTemplate.length > 0) {
      const nextTemplate = normalizeTimeTemplate(event.timeTemplate)
      if (nextTemplate.length > 0) {
        timeTemplate = nextTemplate
      }
    }

    const coverImage = images[0]
    const safeDesc = description.replace(/</g, '＜').replace(/>/g, '＞')
    await db.collection('services').doc(serviceId).update({
      data: {
        name,
        subtitle: subtitle || name,
        coverImage,
        images,
        description: safeDesc ? `<p>${safeDesc}</p>` : `<p>${name}</p>`,
        providerIntro: providerIntro || '专业服务',
        price: priceFen,
        priceUnit,
        duration,
        timeTemplate,
        categoryId,
        updateTime: db.serverDate()
      }
    })
    return success({ _id: serviceId })
  }

  return fail(422, '无效的 action')
}
