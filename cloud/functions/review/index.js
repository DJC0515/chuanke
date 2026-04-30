const cloud = require('wx-server-sdk')
const { canOpenidManageMerchant } = require('./merchantAccess')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

/**
 * 文本内容安全（失败时放行以免误拦，仅明确 risky 时拒绝）
 */
async function tryMsgSecCheckText(content) {
  const text = String(content || '').trim()
  if (!text) return { ok: true }
  try {
    const result = await cloud.openapi.security.msgSecCheck({ content: text })
    const raw = result && result.result ? result.result : result
    const err = Number(raw && (raw.errCode !== undefined ? raw.errCode : raw.errcode))
    if (Number.isFinite(err) && err === 87014) {
      return { ok: false, message: '内容含有违规信息，请修改后重试' }
    }
    return { ok: true }
  } catch (e) {
    console.warn('[review] msgSecCheck 跳过或异常', e && e.message)
    return { ok: true }
  }
}

/** 是否为管理员账号（users.role === 'admin'） */
async function isOpenidAdmin(openid) {
  if (!openid) return false
  const uRes = await db.collection('users').where({ _openid: openid }).limit(1).get().catch(() => null)
  const u = uRes && uRes.data && uRes.data[0]
  return String(u && u.role ? u.role : '') === 'admin'
}

/**
 * 前台可展示的评价条件：未标记 hiddenFromPublic（或不为 true）
 */
function withPublicReviewFilter(baseWhere) {
  return { ...baseWhere, hiddenFromPublic: _.neq(true) }
}

/**
 * 按「前台可见」评价聚合条数与平均分（管理员隐藏/恢复后用于写回商品、服务、店铺）
 */
async function aggregatePublicReviewRating(baseWhere) {
  const w = withPublicReviewFilter(baseWhere)
  const $ = db.command.aggregate
  try {
    const aggRes = await db
      .collection('reviews')
      .aggregate()
      .match(w)
      .group({
        _id: null,
        count: $.sum(1),
        sumRating: $.sum('$rating')
      })
      .end()
    const list = (aggRes && aggRes.data) || []
    if (!list.length) return { count: 0, avg: 0 }
    const row = list[0]
    const count = Math.max(0, Math.floor(Number(row.count || 0)))
    let sumRating = Number(row.sumRating || 0)
    if (!Number.isFinite(sumRating)) sumRating = 0
    const avg = count > 0 ? Number((sumRating / count).toFixed(2)) : 0
    return { count, avg }
  } catch (e) {
    console.warn('[review] aggregatePublicReviewRating 聚合失败，使用内存兜底', e && e.message)
  }
  // 单次拉取上限，单商品/单服务/单店评价量通常远小于此；若超限可再扩展为分段
  const res = await db
    .collection('reviews')
    .where(w)
    .limit(3000)
    .get()
    .catch(() => ({ data: [] }))
  const batch = res.data || []
  let sum = 0
  for (const d of batch) {
    const r = Number(d.rating || 0)
    sum += Math.min(5, Math.max(1, Number.isFinite(r) ? r : 0))
  }
  const count = batch.length
  const avg = count > 0 ? Number((sum / count).toFixed(2)) : 0
  return { count, avg }
}

async function syncProductReviewStatsFromReviews(productId) {
  const pid = String(productId || '').trim()
  if (!pid) return
  const { count, avg } = await aggregatePublicReviewRating({ productId: pid, bizType: 'order' })
  try {
    await db.collection('products').doc(pid).update({
      data: {
        rating: avg,
        reviewCount: count,
        updateTime: db.serverDate()
      }
    })
  } catch (e) {
    console.warn('[review] syncProductReviewStatsFromReviews', pid, e && e.message)
  }
}

async function syncServiceReviewStatsFromReviews(serviceId) {
  const sid = String(serviceId || '').trim()
  if (!sid) return
  const { count, avg } = await aggregatePublicReviewRating({ serviceId: sid, bizType: 'booking' })
  try {
    await db.collection('services').doc(sid).update({
      data: {
        rating: avg,
        reviewCount: count,
        updateTime: db.serverDate()
      }
    })
  } catch (e) {
    console.warn('[review] syncServiceReviewStatsFromReviews', sid, e && e.message)
  }
}

async function syncMerchantShopStatsFromReviews(merchantId) {
  const mid = String(merchantId || '').trim()
  if (!mid) return
  const { count, avg } = await aggregatePublicReviewRating({ merchantId: mid })
  try {
    await db.collection('merchants').doc(mid).update({
      data: {
        shopRating: avg,
        shopReviewCount: count,
        updateTime: db.serverDate()
      }
    })
  } catch (e) {
    console.warn('[review] syncMerchantShopStatsFromReviews', mid, e && e.message)
  }
}

/** 一条评价变更可见性后，按 reviews 重算关联实体上的评分与条数 */
async function syncAggregatesAfterModeration(reviewDoc) {
  const d = reviewDoc || {}
  const bizType = String(d.bizType || '')
  const mid = String(d.merchantId || '')
  const productId = String(d.productId || '')
  const serviceId = String(d.serviceId || '')
  if (bizType === 'order' && productId) await syncProductReviewStatsFromReviews(productId)
  if (bizType === 'booking' && serviceId) await syncServiceReviewStatsFromReviews(serviceId)
  if (mid) await syncMerchantShopStatsFromReviews(mid)
}

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

async function ensureReviewsCollection() {
  await db.collection('reviews').limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection('reviews')
      return
    }
    throw new Error('reviews 集合不存在，请先在云开发控制台创建')
  })
}

async function getUserProfile(openid) {
  const res = await db.collection('users').where({ _openid: openid }).limit(1).get().catch(() => null)
  const u = res && res.data && res.data[0] ? res.data[0] : {}
  return {
    nickName: String(u.nickName || '').trim() || '用户',
    avatarUrl: String(u.avatarUrl || '').trim()
  }
}

/** 订单行里指定商品的可评条数 = 该行购买件数之和 */
function computeOrderReviewQuotaForProduct(order, productId) {
  const pid = String(productId || '').trim()
  const items = order.items || []
  let sum = 0
  let matched = false
  for (const it of items) {
    if (String(it.productId || '') !== pid) continue
    matched = true
    sum += Math.max(1, Number(it.quantity || 1))
  }
  if (matched) return Math.max(1, sum)
  const first = items[0] || {}
  return Math.max(1, Number(first.quantity || 1))
}

function findOrderItemLineForProduct(order, productId) {
  const pid = String(productId || '').trim()
  const items = order.items || []
  const line = items.find((it) => String(it.productId || '') === pid)
  return line || items[0] || {}
}

/**
 * 解析本次评价对应的商品 ID：优先使用详情页/订单列表传入的 productId，否则取首行（兼容旧入口）
 */
function resolveProductIdForOrderReview(order, productIdFromClient) {
  const items = order.items || []
  const client = String(productIdFromClient || '').trim()
  if (client && items.some((it) => String(it.productId || '') === client)) {
    return client
  }
  const first = items[0] || {}
  return String(first.productId || '')
}

/** 订单整单可评总条数 = 各行购买件数之和（与小程序 orderUnified.computeOrderReviewQuota 一致） */
function computeOrderTotalReviewSlots(order) {
  const items = order.items || []
  let sum = 0
  for (const it of items) {
    sum += Math.max(1, Number(it.quantity || 1))
  }
  return Math.max(1, sum)
}

/** 已写入 reviews 的条数（按订单+商品），作为可评次数判定的真实来源 */
async function countOrderProductReviews(orderId, productId, openid) {
  const oid = String(orderId || '')
  const pid = String(productId || '')
  if (!oid || !pid) return 0
  const res = await db
    .collection('reviews')
    .where({
      bizType: 'order',
      orderId: oid,
      productId: pid,
      _openid: openid
    })
    .count()
  return (res && res.total) || 0
}

/** 评价展示：订单快照（规格、件数等） */
function buildPurchaseSnapshotFromOrderItem(item) {
  const specs = Array.isArray(item.skuSpecs) ? item.skuSpecs : []
  const specParts = specs
    .map((s) => `${String(s.specName || '').trim()}：${String(s.specValue || '').trim()}`)
    .filter((x) => x.length > 1)
  const specText = specParts.length ? specParts.join('；') : '默认规格'
  return {
    productName: String(item.name || ''),
    quantity: Math.max(1, Number(item.quantity || 1)),
    skuId: String(item.skuId || ''),
    skuSpecs: specs,
    specText,
    image: String(item.image || '')
  }
}

/** 服务预约快照 */
function buildPurchaseSnapshotFromBooking(booking) {
  const slot = booking.bookingSlot || {}
  const slotStr = slot.start && slot.end ? `${slot.start}-${slot.end}` : ''
  return {
    serviceName: String(booking.serviceName || ''),
    bookingDate: String(booking.bookingDate || ''),
    bookingSlotText: slotStr,
    priceFen: Number(booking.price || 0)
  }
}

/** 更新商品评分（增量平均）— 事务内 */
async function bumpProductRatingTx(transaction, productId, newRating) {
  if (!productId) return
  const pr = await transaction.collection('products').doc(productId).get()
  const p = pr && pr.data ? pr.data : null
  if (!p) return
  const rc = Number(p.reviewCount || 0)
  const oldAvg = Number(p.rating || 0)
  const newRc = rc + 1
  const newAvg = newRc === 1 ? newRating : (oldAvg * rc + newRating) / newRc
  await transaction.collection('products').doc(productId).update({
    data: {
      rating: Number(newAvg.toFixed(2)),
      reviewCount: newRc,
      updateTime: db.serverDate()
    }
  })
}

/** 更新服务评分 — 事务内 */
async function bumpServiceRatingTx(transaction, serviceId, newRating) {
  if (!serviceId) return
  const pr = await transaction.collection('services').doc(serviceId).get()
  const p = pr && pr.data ? pr.data : null
  if (!p) return
  const rc = Number(p.reviewCount || 0)
  const oldAvg = Number(p.rating || 0)
  const newRc = rc + 1
  const newAvg = newRc === 1 ? newRating : (oldAvg * rc + newRating) / newRc
  await transaction.collection('services').doc(serviceId).update({
    data: {
      rating: Number(newAvg.toFixed(2)),
      reviewCount: newRc,
      updateTime: db.serverDate()
    }
  })
}

/**
 * 店铺维度聚合评分（写时扩散）：仅累加真实评价产生的 shopRating / shopReviewCount，
 * 与商户后台手工字段 rating 解耦。
 */
async function bumpMerchantShopStatsTx(transaction, merchantId, newRating) {
  if (!merchantId) return
  const mr = await transaction.collection('merchants').doc(merchantId).get()
  const m = mr && mr.data ? mr.data : null
  if (!m) return
  const rc = Number(m.shopReviewCount || 0)
  const oldAvg = Number(m.shopRating || 0)
  const newRc = rc + 1
  const newAvg = newRc === 1 ? newRating : (oldAvg * rc + newRating) / newRc
  await transaction.collection('merchants').doc(merchantId).update({
    data: {
      shopRating: Number(newAvg.toFixed(2)),
      shopReviewCount: newRc,
      updateTime: db.serverDate()
    }
  })
}

async function submitOrderReview(openid, orderId, rating, content, images, productIdFromClient) {
  await ensureReviewsCollection()
  const profile = await getUserProfile(openid)
  const oid = String(orderId || '')
  let reviewIdOut = ''
  try {
    await db.runTransaction(async (transaction) => {
      const ores = await transaction.collection('orders').doc(oid).get()
      const ord = ores && ores.data ? ores.data : null
      if (!ord) throw new Error('订单不存在')
      if (ord._openid !== openid) throw new Error('无权评价该订单')
      if (ord.status !== 'completed') throw new Error('仅已完成订单可评价')

      const productId = resolveProductIdForOrderReview(ord, productIdFromClient)
      if (!productId) throw new Error('订单商品信息异常')

      const quota = computeOrderReviewQuotaForProduct(ord, productId)

      // 以 reviews 集合实际条数为准，避免仅依赖 orders.reviewSubmitCount 导致重复评价
      const allBefore = await transaction
        .collection('reviews')
        .where({ bizType: 'order', orderId: oid, _openid: openid })
        .get()
      const prevTotal = (allBefore.data || []).length
      const prodBefore = await transaction
        .collection('reviews')
        .where({
          bizType: 'order',
          orderId: oid,
          productId,
          _openid: openid
        })
        .get()
      let submitted = (prodBefore.data || []).length

      if (ord.reviewed === true && submitted === 0) {
        submitted = quota
      }
      if (submitted >= quota) throw new Error('该订单可评价次数已用完')

      const line = findOrderItemLineForProduct(ord, productId)
      const purchaseSnapshot = buildPurchaseSnapshotFromOrderItem(line)
      const reviewSeq = submitted + 1

      const reviewDoc = {
        _openid: openid,
        bizType: 'order',
        orderId: oid,
        productId,
        merchantId: String(ord.merchantId || ''),
        rating,
        content,
        images,
        nickName: profile.nickName,
        avatarUrl: profile.avatarUrl,
        purchaseSnapshot,
        reviewSeq,
        moderationStatus: 'approved',
        createTime: db.serverDate()
      }

      const addRes = await transaction.collection('reviews').add({ data: reviewDoc })
      reviewIdOut = String((addRes && addRes._id) || '')
      if (!reviewIdOut) throw new Error('评价写入失败')

      const totalAfter = prevTotal + 1
      const slots = computeOrderTotalReviewSlots(ord)
      const fullyReviewed = totalAfter >= slots

      await transaction.collection('orders').doc(oid).update({
        data: {
          reviewSubmitCount: totalAfter,
          reviewed: fullyReviewed,
          lastReviewId: reviewIdOut,
          reviewTime: db.serverDate(),
          updateTime: db.serverDate()
        }
      })

      await bumpProductRatingTx(transaction, productId, rating)
      const mid = String(ord.merchantId || '')
      if (mid) await bumpMerchantShopStatsTx(transaction, mid, rating)
    })
  } catch (err) {
    const msg = String(err && err.message ? err.message : err)
    if (
      msg.includes('无权') ||
      msg.includes('仅已') ||
      msg.includes('次数') ||
      msg.includes('异常') ||
      msg.includes('不存在') ||
      msg.includes('用完')
    ) {
      return fail(1002, msg)
    }
    console.error('[review] submitOrderReview 事务失败', err)
    return fail(500, '提交失败，请稍后重试')
  }
  return success({ reviewId: reviewIdOut })
}

async function submitBookingReview(openid, bookingId, rating, content, images) {
  await ensureReviewsCollection()
  const profile = await getUserProfile(openid)
  let reviewIdOut = ''
  try {
    await db.runTransaction(async (transaction) => {
      const bres = await transaction.collection('bookings').doc(bookingId).get()
      const booking = bres && bres.data ? bres.data : null
      if (!booking) throw new Error('预约不存在')
      if (booking._openid !== openid) throw new Error('无权评价该预约')
      if (booking.status !== 'completed') throw new Error('仅已完成服务可评价')
      if (booking.reviewed === true) throw new Error('该预约已评价')

      const serviceId = String(booking.serviceId || '')
      if (!serviceId) throw new Error('服务信息异常')

      const purchaseSnapshot = buildPurchaseSnapshotFromBooking(booking)
      const reviewDoc = {
        _openid: openid,
        bizType: 'booking',
        bookingId,
        serviceId,
        merchantId: String(booking.merchantId || ''),
        rating,
        content,
        images,
        nickName: profile.nickName,
        avatarUrl: profile.avatarUrl,
        purchaseSnapshot,
        reviewSeq: 1,
        moderationStatus: 'approved',
        createTime: db.serverDate()
      }

      const addRes = await transaction.collection('reviews').add({ data: reviewDoc })
      reviewIdOut = String((addRes && addRes._id) || '')
      if (!reviewIdOut) throw new Error('评价写入失败')

      await transaction.collection('bookings').doc(bookingId).update({
        data: {
          reviewed: true,
          lastReviewId: reviewIdOut,
          reviewTime: db.serverDate(),
          updateTime: db.serverDate()
        }
      })
      await bumpServiceRatingTx(transaction, serviceId, rating)
      const mid = String(booking.merchantId || '')
      if (mid) await bumpMerchantShopStatsTx(transaction, mid, rating)
    })
  } catch (err) {
    const msg = String(err && err.message ? err.message : err)
    if (
      msg.includes('无权') ||
      msg.includes('仅已') ||
      msg.includes('已评价') ||
      msg.includes('异常') ||
      msg.includes('不存在')
    ) {
      return fail(1002, msg)
    }
    console.error('[review] submitBookingReview 事务失败', err)
    return fail(500, '提交失败，请稍后重试')
  }
  return success({ reviewId: reviewIdOut })
}

function normalizeReviewRow(doc) {
  const d = doc || {}
  const t = d.createTime
  let dateText = ''
  try {
    const dt = t ? new Date(t) : null
    if (dt && !isNaN(dt.getTime())) {
      const m = String(dt.getMonth() + 1).padStart(2, '0')
      const day = String(dt.getDate()).padStart(2, '0')
      dateText = `${m}-${day}`
    }
  } catch (e) {
    dateText = ''
  }
  const starN = Math.round(Math.min(5, Math.max(1, Number(d.rating || 0))))
  const starsText = `${'★'.repeat(starN)}${'☆'.repeat(5 - starN)}`
  const ps = d.purchaseSnapshot || {}
  const biz = String(d.bizType || '')
  let purchaseLine = ''
  if (biz === 'order' && (ps.specText || ps.productName)) {
    const q = Math.max(1, Number(ps.quantity || 1))
    const spec = String(ps.specText || '').trim()
    purchaseLine = spec ? `购买：${spec}${q > 1 ? ` ×${q}件` : ''}` : `购买：${String(ps.productName || '商品')}${q > 1 ? ` ×${q}件` : ''}`
  } else if (biz === 'booking' && (ps.serviceName || ps.bookingDate)) {
    const parts = [String(ps.serviceName || '').trim(), String(ps.bookingDate || '').trim()]
    if (String(ps.bookingSlotText || '').trim()) parts.push(String(ps.bookingSlotText).trim())
    purchaseLine = `预约：${parts.filter(Boolean).join(' · ')}`
  }
  const mr = d.merchantReply || {}
  const replyContent = String(mr.content || '').trim()
  let replyTimeText = ''
  try {
    const rt = mr.replyTime
    const dt = rt ? new Date(rt) : null
    if (dt && !isNaN(dt.getTime())) {
      const y = dt.getFullYear()
      const m = String(dt.getMonth() + 1).padStart(2, '0')
      const day = String(dt.getDate()).padStart(2, '0')
      const hh = String(dt.getHours()).padStart(2, '0')
      const mm = String(dt.getMinutes()).padStart(2, '0')
      replyTimeText = `${y}-${m}-${day} ${hh}:${mm}`
    }
  } catch (e) {
    replyTimeText = ''
  }
  return {
    id: String(d._id || ''),
    nick: String(d.nickName || '用户'),
    avatar: String(d.avatarUrl || '').trim() || 'https://dummyimage.com/120x120/e8ecf1/8899aa&text=user',
    starsText,
    dateText,
    content: String(d.content || ''),
    images: Array.isArray(d.images) ? d.images.filter(Boolean) : [],
    purchaseLine,
    hasMerchantReply: replyContent.length > 0,
    merchantReplyContent: replyContent,
    merchantReplyTimeText: replyTimeText
  }
}

/** 商品/服务评价列表共用查询（无需登录即可浏览） */
async function queryReviewsByWhere(where, page, pageSize) {
  await ensureReviewsCollection()
  const wherePublic = withPublicReviewFilter(where)
  const countRes = await db.collection('reviews').where(wherePublic).count()
  const total = countRes.total || 0
  const skip = (page - 1) * pageSize

  try {
    const listRes = await db
      .collection('reviews')
      .where(wherePublic)
      .orderBy('createTime', 'desc')
      .skip(skip)
      .limit(pageSize)
      .get()
    const list = (listRes.data || []).map((doc) => normalizeReviewRow(doc))
    return success({
      list,
      total,
      page,
      pageSize,
      hasMore: skip + list.length < total
    })
  } catch (e) {
    console.warn('[review] 评价分页失败，使用内存兜底', e && e.message)
    const listRes = await db.collection('reviews').where(wherePublic).limit(200).get()
    const sorted = (listRes.data || []).slice().sort((a, b) => {
      const ta = a.createTime ? new Date(a.createTime).getTime() : 0
      const tb = b.createTime ? new Date(b.createTime).getTime() : 0
      return tb - ta
    })
    const pageSlice = sorted.slice(skip, skip + pageSize)
    const list = pageSlice.map((doc) => normalizeReviewRow(doc))
    return success({
      list,
      total,
      page,
      pageSize,
      hasMore: skip + pageSlice.length < total
    })
  }
}

async function findReviewableOrderForProduct(openid, event) {
  const productId = String(event.productId || '').trim()
  if (!productId) return fail(422, 'productId 不能为空')
  const res = await db
    .collection('orders')
    .where({ _openid: openid, status: 'completed' })
    .limit(100)
    .get()
    .catch(() => ({ data: [] }))
  const rows = (res && res.data) || []
  for (const o of rows) {
    const items = o.items || []
    const hit = items.some((it) => String(it.productId || '') === productId)
    if (!hit) continue
    const quota = computeOrderReviewQuotaForProduct(o, productId)
    let submitted = await countOrderProductReviews(String(o._id || ''), productId, openid)
    if (o.reviewed === true && submitted === 0) {
      submitted = quota
    }
    if (submitted >= quota) continue
    return success({ orderId: String(o._id || '') })
  }
  return success({ orderId: '' })
}

/** 评价页展示：订单/预约快照与剩余可评次数（需登录且本人） */
async function getReviewSubmitContext(openid, event) {
  const bizType = String(event.bizType || '')
  const id = String(event.id || '').trim()
  if (!id) return fail(422, 'id 不能为空')
  if (bizType === 'order') {
    const orderRes = await db.collection('orders').doc(id).get().catch(() => null)
    const order = orderRes && orderRes.data ? orderRes.data : null
    if (!order) return fail(404, '订单不存在')
    if (order._openid !== openid) return fail(403, '无权查看')
    if (order.status !== 'completed') return fail(1002, '仅已完成订单可评价')
    const productIdFromEvent = String(event.productId || '').trim()
    const productId = resolveProductIdForOrderReview(order, productIdFromEvent)
    if (!productId) return fail(422, '订单商品信息异常')
    const line = findOrderItemLineForProduct(order, productId)
    const quota = computeOrderReviewQuotaForProduct(order, productId)
    let submitted = await countOrderProductReviews(id, productId, openid)
    if (order.reviewed === true && submitted === 0) {
      submitted = quota
    }
    return success({
      purchaseSnapshot: buildPurchaseSnapshotFromOrderItem(line),
      quota,
      submitted,
      remaining: Math.max(0, quota - submitted),
      canSubmit: submitted < quota
    })
  }
  if (bizType === 'booking') {
    const bRes = await db.collection('bookings').doc(id).get().catch(() => null)
    const booking = bRes && bRes.data ? bRes.data : null
    if (!booking) return fail(404, '预约不存在')
    if (booking._openid !== openid) return fail(403, '无权查看')
    if (booking.status !== 'completed') return fail(1002, '仅已完成服务可评价')
    const quota = 1
    const submitted = booking.reviewed === true ? 1 : 0
    return success({
      purchaseSnapshot: buildPurchaseSnapshotFromBooking(booking),
      quota,
      submitted,
      remaining: booking.reviewed ? 0 : 1,
      canSubmit: !booking.reviewed
    })
  }
  return fail(422, 'bizType 无效')
}

/** 管理员端列表行（含业务维度与是否已隐藏） */
function normalizeAdminReviewRow(doc, merchantNameMap) {
  const base = normalizeReviewRow(doc)
  const d = doc || {}
  const mid = String(d.merchantId || '')
  const bizType = String(d.bizType || '')
  let bizTag = bizType === 'booking' ? '服务预约' : '商品订单'
  const ms = String(d.moderationStatus || '').trim()
  return {
    ...base,
    merchantId: mid,
    merchantName: String((merchantNameMap && merchantNameMap[mid]) || mid || '-'),
    bizType,
    bizTag,
    orderId: String(d.orderId || ''),
    bookingId: String(d.bookingId || ''),
    productId: String(d.productId || ''),
    serviceId: String(d.serviceId || ''),
    hiddenFromPublic: d.hiddenFromPublic === true,
    moderationStatus: ms || (d.hiddenFromPublic ? 'hidden' : 'approved'),
    isPendingModeration: ms === 'pending'
  }
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 状态：all | visible | hidden | pending；与 keyword 组合为 AND */
function buildAdminListWhere(statusFilter, keyword) {
  const sf = String(statusFilter || 'visible').trim()
  const parts = []
  if (sf === 'visible') {
    parts.push({ hiddenFromPublic: _.neq(true) })
  } else if (sf === 'hidden') {
    parts.push({ hiddenFromPublic: true })
  } else if (sf === 'pending') {
    parts.push({ moderationStatus: 'pending' })
  }
  const kw = String(keyword || '').trim()
  if (kw) {
    const safe = escapeRegex(kw)
    parts.push(
      _.or([
        { content: db.RegExp({ regexp: safe, options: 'i' }) },
        { nickName: db.RegExp({ regexp: safe, options: 'i' }) }
      ])
    )
  }
  if (parts.length === 0) return null
  if (parts.length === 1) return parts[0]
  return _.and(parts)
}

function filterAdminReviewsInMemory(rows, statusFilter, keyword) {
  const sf = String(statusFilter || 'visible').trim()
  const kw = String(keyword || '').trim().toLowerCase()
  return rows.filter((d) => {
    if (sf === 'visible') {
      if (d.hiddenFromPublic === true) return false
    } else if (sf === 'hidden') {
      if (d.hiddenFromPublic !== true) return false
    } else if (sf === 'pending') {
      if (String(d.moderationStatus || '') !== 'pending') return false
    }
    if (kw) {
      const c = String(d.content || '').toLowerCase()
      const n = String(d.nickName || '').toLowerCase()
      if (!c.includes(kw) && !n.includes(kw)) return false
    }
    return true
  })
}

async function adminListReviews(openid, event) {
  if (!openid) return fail(401, '未登录')
  if (!(await isOpenidAdmin(openid))) return fail(403, '无权操作，需管理员权限')
  await ensureReviewsCollection()
  const page = Math.max(1, Number(event.page || 1))
  const pageSize = Math.max(1, Math.min(30, Number(event.pageSize || 15)))
  const skip = (page - 1) * pageSize
  const statusFilter = String(event.statusFilter || 'visible').trim()
  const keyword = String(event.keyword || '').trim()

  const where = buildAdminListWhere(statusFilter, keyword)

  async function enrichAndMap(rawDocs) {
    const mids = rawDocs.map((x) => String((x && x.merchantId) || '')).filter(Boolean)
    const uniq = [...new Set(mids)]
    const merchantNameMap = {}
    await Promise.all(
      uniq.map(async (id) => {
        try {
          const doc = await db.collection('merchants').doc(id).get()
          const m = doc && doc.data
          merchantNameMap[id] = String((m && (m.name || m.shopName)) || '').trim() || id
        } catch (e) {
          merchantNameMap[id] = id
        }
      })
    )
    return rawDocs.map((doc) => normalizeAdminReviewRow(doc, merchantNameMap))
  }

  let total = 0
  let list = []
  let hasMore = false

  try {
    let totalRes
    let listRes
    if (where === null) {
      totalRes = await db.collection('reviews').count()
      total = (totalRes && totalRes.total) || 0
      listRes = await db
        .collection('reviews')
        .orderBy('createTime', 'desc')
        .skip(skip)
        .limit(pageSize)
        .get()
    } else {
      totalRes = await db.collection('reviews').where(where).count()
      total = (totalRes && totalRes.total) || 0
      listRes = await db
        .collection('reviews')
        .where(where)
        .orderBy('createTime', 'desc')
        .skip(skip)
        .limit(pageSize)
        .get()
    }
    const raw = listRes.data || []
    list = await enrichAndMap(raw)
    hasMore = skip + raw.length < total
  } catch (e) {
    console.warn('[review] adminListReviews 条件查询失败，内存筛选兜底', e && e.message)
    const all = await db.collection('reviews').limit(2000).get().catch(() => ({ data: [] }))
    const rows = filterAdminReviewsInMemory(all.data || [], statusFilter, keyword)
    total = rows.length
    const sorted = rows.slice().sort((a, b) => {
      const ta = a.createTime ? new Date(a.createTime).getTime() : 0
      const tb = b.createTime ? new Date(b.createTime).getTime() : 0
      return tb - ta
    })
    const pageSlice = sorted.slice(skip, skip + pageSize)
    list = await enrichAndMap(pageSlice)
    hasMore = skip + pageSlice.length < total
  }

  return success({
    list,
    total,
    page,
    pageSize,
    hasMore
  })
}

/** 彻底删除评价并重算聚合分（管理员） */
async function adminDeleteReview(openid, event) {
  if (!openid) return fail(401, '未登录')
  if (!(await isOpenidAdmin(openid))) return fail(403, '无权操作，需管理员权限')
  const reviewId = String(event.reviewId || '').trim()
  if (!reviewId) return fail(422, 'reviewId 不能为空')
  await ensureReviewsCollection()
  let existing = null
  try {
    const snap = await db.collection('reviews').doc(reviewId).get()
    existing = snap && snap.data
  } catch (e) {
    return fail(500, '读取评价失败')
  }
  if (!existing) return fail(404, '评价不存在')
  try {
    await db.collection('reviews').doc(reviewId).remove()
  } catch (e) {
    console.error('[review] adminDeleteReview remove', e)
    return fail(500, '删除失败')
  }
  try {
    await syncAggregatesAfterModeration(existing)
  } catch (e) {
    console.error('[review] adminDeleteReview 重算评分', e)
    return fail(500, '评价已删除，但重算评分失败，请稍后在云开发控制台检查聚合数据')
  }
  return success({ ok: true, reviewId })
}

/** 批量隐藏 / 恢复 / 删除，单次最多 30 条 */
async function adminBatchReviewOps(openid, event) {
  if (!openid) return fail(401, '未登录')
  if (!(await isOpenidAdmin(openid))) return fail(403, '无权操作，需管理员权限')
  const op = String(event.operation || '').trim()
  const ids = Array.isArray(event.reviewIds) ? event.reviewIds.map((x) => String(x || '').trim()).filter(Boolean) : []
  if (!['hide', 'restore', 'delete'].includes(op)) return fail(422, 'operation 无效')
  if (!ids.length) return fail(422, '请选择至少一条评价')
  const slice = ids.slice(0, 30)
  let ok = 0
  const errors = []
  for (const reviewId of slice) {
    try {
      if (op === 'delete') {
        const r = await adminDeleteReview(openid, { reviewId })
        if (r && r.code === 0) ok += 1
        else errors.push(`${reviewId}:${(r && r.message) || '失败'}`)
      } else if (op === 'hide') {
        const r = await adminSetReviewHidden(openid, { reviewId, hidden: true })
        if (r && r.code === 0) ok += 1
        else errors.push(`${reviewId}:${(r && r.message) || '失败'}`)
      } else if (op === 'restore') {
        const r = await adminSetReviewHidden(openid, { reviewId, hidden: false })
        if (r && r.code === 0) ok += 1
        else errors.push(`${reviewId}:${(r && r.message) || '失败'}`)
      }
    } catch (e) {
      errors.push(`${reviewId}:${e && e.message}`)
    }
  }
  return success({ processed: ok, total: slice.length, errors })
}

async function adminSetReviewHidden(openid, event) {
  if (!openid) return fail(401, '未登录')
  if (!(await isOpenidAdmin(openid))) return fail(403, '无权操作，需管理员权限')
  const reviewId = String(event.reviewId || '').trim()
  if (event.hidden !== true && event.hidden !== false) return fail(422, 'hidden 需为 true（前台隐藏）或 false（恢复展示）')
  const hidden = event.hidden === true
  if (!reviewId) return fail(422, 'reviewId 不能为空')
  await ensureReviewsCollection()
  let existing = null
  try {
    const snap = await db.collection('reviews').doc(reviewId).get()
    existing = snap && snap.data
  } catch (e) {
    console.error('[review] adminSetReviewHidden 读取评价', e)
    return fail(500, '读取评价失败')
  }
  if (!existing) return fail(404, '评价不存在')
  const oldHidden = existing.hiddenFromPublic === true
  if (oldHidden === hidden) {
    return success({ ok: true, reviewId, hiddenFromPublic: !!hidden, skipped: true })
  }
  try {
    await db
      .collection('reviews')
      .doc(reviewId)
      .update({
        data: {
          hiddenFromPublic: !!hidden,
          updateTime: db.serverDate()
        }
      })
  } catch (e) {
    console.error('[review] adminSetReviewHidden 更新评价', e)
    return fail(500, '更新失败')
  }
  try {
    await syncAggregatesAfterModeration(existing)
  } catch (e) {
    console.error('[review] adminSetReviewHidden 重算评分', e)
    return fail(500, '评价状态已更新，但重算评分失败，请稍后重试或联系技术')
  }
  return success({ ok: true, reviewId, hiddenFromPublic: !!hidden })
}

/** 商户端：本店评价分页（含前台已隐藏项，便于跟进管理） */
async function merchantListReviews(openid, event) {
  if (!openid) return fail(401, '未登录')
  const merchantId = String(event.merchantId || '').trim()
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看')
  await ensureReviewsCollection()
  const page = Math.max(1, Number(event.page || 1))
  const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
  const skip = (page - 1) * pageSize
  const where = { merchantId }
  let total = 0
  const countRes = await db.collection('reviews').where(where).count().catch(() => ({ total: 0 }))
  total = (countRes && countRes.total) || 0
  try {
    const listRes = await db
      .collection('reviews')
      .where(where)
      .orderBy('createTime', 'desc')
      .skip(skip)
      .limit(pageSize)
      .get()
    const list = (listRes.data || []).map((doc) => {
      const row = normalizeReviewRow(doc)
      const d = doc || {}
      const bizType = String(d.bizType || '')
      const bizTag = bizType === 'booking' ? '服务' : '商品'
      return {
        ...row,
        bizTag,
        orderId: String(d.orderId || ''),
        bookingId: String(d.bookingId || ''),
        productId: String(d.productId || ''),
        serviceId: String(d.serviceId || ''),
        hiddenFromPublic: d.hiddenFromPublic === true
      }
    })
    return success({
      list,
      total,
      page,
      pageSize,
      hasMore: skip + list.length < total
    })
  } catch (e) {
    console.warn('[review] merchantListReviews orderBy 失败，内存兜底', e && e.message)
    const all = await db.collection('reviews').where(where).limit(500).get().catch(() => ({ data: [] }))
    const sorted = (all.data || []).slice().sort((a, b) => {
      const ta = a.createTime ? new Date(a.createTime).getTime() : 0
      const tb = b.createTime ? new Date(b.createTime).getTime() : 0
      return tb - ta
    })
    total = sorted.length
    const pageSlice = sorted.slice(skip, skip + pageSize)
    const list = pageSlice.map((doc) => {
      const row = normalizeReviewRow(doc)
      const d = doc || {}
      const bizType = String(d.bizType || '')
      const bizTag = bizType === 'booking' ? '服务' : '商品'
      return {
        ...row,
        bizTag,
        orderId: String(d.orderId || ''),
        bookingId: String(d.bookingId || ''),
        productId: String(d.productId || ''),
        serviceId: String(d.serviceId || ''),
        hiddenFromPublic: d.hiddenFromPublic === true
      }
    })
    return success({
      list,
      total,
      page,
      pageSize,
      hasMore: skip + list.length < total
    })
  }
}

/** 商户公开回复某条评价 */
async function merchantReplyReview(openid, event) {
  if (!openid) return fail(401, '未登录')
  const reviewId = String(event.reviewId || '').trim()
  const reply = String(event.reply || '').trim()
  if (!reviewId) return fail(422, 'reviewId 不能为空')
  if (reply.length < 1 || reply.length > 500) return fail(422, '回复内容 1～500 字')
  const sec = await tryMsgSecCheckText(reply)
  if (!sec.ok) return fail(1003, sec.message || '内容未通过安全检测')
  await ensureReviewsCollection()
  let existing = null
  try {
    const snap = await db.collection('reviews').doc(reviewId).get()
    existing = snap && snap.data
  } catch (e) {
    return fail(500, '读取评价失败')
  }
  if (!existing) return fail(404, '评价不存在')
  const mid = String(existing.merchantId || '')
  if (!(await canOpenidManageMerchant(db, openid, mid))) return fail(403, '无权重回复')
  try {
    await db
      .collection('reviews')
      .doc(reviewId)
      .update({
        data: {
          merchantReply: {
            content: reply,
            replyTime: db.serverDate()
          },
          updateTime: db.serverDate()
        }
      })
  } catch (e) {
    console.error('[review] merchantReplyReview 更新', e)
    return fail(500, '保存失败')
  }
  return success({ ok: true, reviewId })
}

async function findReviewableBookingForService(openid, event) {
  const serviceId = String(event.serviceId || '').trim()
  if (!serviceId) return fail(422, 'serviceId 不能为空')
  const res = await db
    .collection('bookings')
    .where({
      _openid: openid,
      serviceId,
      status: 'completed'
    })
    .limit(50)
    .get()
    .catch(() => ({ data: [] }))
  const rows = (res && res.data) || []
  for (const b of rows) {
    if (b.reviewed === true) continue
    return success({ bookingId: String(b._id || '') })
  }
  return success({ bookingId: '' })
}

exports.main = async (event) => {
  const action = String(event?.action || '')
  try {
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')

    if (action === 'getProductReviews') {
      const productId = String(event.productId || '')
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
      if (!productId) return fail(422, 'productId 不能为空')
      return await queryReviewsByWhere({ productId, bizType: 'order' }, page, pageSize)
    }

    if (action === 'getServiceReviews') {
      const serviceId = String(event.serviceId || '')
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
      if (!serviceId) return fail(422, 'serviceId 不能为空')
      return await queryReviewsByWhere({ serviceId, bizType: 'booking' }, page, pageSize)
    }

    if (action === 'findReviewableOrderForProduct') {
      if (!openid) return success({ orderId: '' })
      return await findReviewableOrderForProduct(openid, event)
    }

    if (action === 'findReviewableBookingForService') {
      if (!openid) return success({ bookingId: '' })
      return await findReviewableBookingForService(openid, event)
    }

    if (action === 'getReviewSubmitContext') {
      if (!openid) return fail(401, '未登录')
      return await getReviewSubmitContext(openid, event)
    }

    if (action === 'merchantListReviews') {
      return await merchantListReviews(openid, event)
    }

    if (action === 'merchantReplyReview') {
      return await merchantReplyReview(openid, event)
    }

    if (action === 'adminListReviews') {
      return await adminListReviews(openid, event)
    }

    if (action === 'adminSetReviewHidden') {
      return await adminSetReviewHidden(openid, event)
    }

    if (action === 'adminDeleteReview') {
      return await adminDeleteReview(openid, event)
    }

    if (action === 'adminBatchReviewOps') {
      return await adminBatchReviewOps(openid, event)
    }

    if (!openid) return fail(401, '未登录')

    /** 商户工作台「近期动态」：本店最近评价（与订单动态合并展示） */
    if (action === 'getMerchantRecent') {
      const merchantId = String(event.merchantId || '').trim()
      const limit = Math.min(20, Math.max(1, Number(event.limit || 10)))
      if (!merchantId) return fail(422, 'merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该商户评价')
      await ensureReviewsCollection()
      const listRes = await db
        .collection('reviews')
        .where(withPublicReviewFilter({ merchantId }))
        .limit(200)
        .get()
        .catch(() => null)
      const raw = listRes && listRes.data ? listRes.data : []
      const sorted = raw.slice().sort((a, b) => {
        const ta = a.createTime ? new Date(a.createTime).getTime() : 0
        const tb = b.createTime ? new Date(b.createTime).getTime() : 0
        return tb - ta
      })
      return success({ list: sorted.slice(0, limit) })
    }

    if (action === 'submitReview') {
      const bizType = String(event.bizType || '')
      const rating = Number(event.rating || 0)
      const content = String(event.content || '').trim()
      const images = Array.isArray(event.images) ? event.images.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 3) : []

      if (!['order', 'booking'].includes(bizType)) return fail(422, 'bizType 无效')
      if (rating < 1 || rating > 5 || !Number.isFinite(rating)) return fail(422, '请选择 1～5 星评分')
      if (content.length < 5) return fail(422, '评价内容至少 5 个字')
      if (content.length > 500) return fail(422, '评价内容不超过 500 字')
      const secUser = await tryMsgSecCheckText(content)
      if (!secUser.ok) return fail(1003, secUser.message || '评价内容未通过安全检测')

      if (bizType === 'order') {
        const orderId = String(event.orderId || '')
        if (!orderId) return fail(422, 'orderId 不能为空')
        const productId = String(event.productId || '').trim()
        return await submitOrderReview(openid, orderId, rating, content, images, productId)
      }

      const bookingId = String(event.bookingId || '')
      if (!bookingId) return fail(422, 'bookingId 不能为空')
      return await submitBookingReview(openid, bookingId, rating, content, images)
    }

    return fail(422, '无效的 action')
  } catch (error) {
    console.error('[review] 执行失败', error)
    return fail(500, `执行失败: ${error.message || '未知错误'}`)
  }
}
