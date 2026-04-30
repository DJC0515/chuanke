const cloud = require('wx-server-sdk')
const { canOpenidManageMerchant } = require('./merchantAccess')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

/** 将数组按固定长度分块（用于 _.in 批量查询） */
function chunkArray(arr, size) {
  const out = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

function nowIso() {
  return new Date().toISOString()
}

function normalizeText(value, maxLen) {
  const text = String(value || '').trim()
  return maxLen ? text.slice(0, maxLen) : text
}

function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 11)
}

function normalizeChoice(value, allowed, fallback) {
  const text = normalizeText(value, 40)
  if (allowed.includes(text)) return text
  return fallback
}

function normalizeMerchantId(value) {
  const text = normalizeText(value, 64)
  if (!text) return ''
  if (!/^[a-zA-Z0-9_-]+$/.test(text)) return ''
  return text
}

/** 云存储 fileID 或 https 外链（头像/封面） */
function normalizeMediaUrl(value, maxLen) {
  const s = String(value || '').trim()
  if (!s) return ''
  if (s.length > (maxLen || 512)) return s.slice(0, maxLen || 512)
  if (s.startsWith('cloud://')) return s
  if (s.startsWith('https://') || s.startsWith('http://')) return s
  return ''
}

function normalizeTimeHHmm(value, fallback) {
  const s = String(value || '').trim()
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) return s
  return fallback || '09:00'
}

function normalizeCoverImages(arr) {
  if (!Array.isArray(arr)) return []
  const out = []
  for (const x of arr) {
    const u = normalizeMediaUrl(x, 512)
    if (u) out.push(u)
    if (out.length >= 6) break
  }
  return out
}

/**
 * 店铺设置读：商户端「店铺设置」页
 */
async function getShopSettings(openid, event) {
  const merchantId = String(event?.merchantId || '').trim()
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该店铺')
  const docRes = await db.collection('merchants').doc(merchantId).get().catch(() => null)
  const d = docRes && docRes.data
  if (!d) return fail(404, '店铺不存在')
  const coverImages = Array.isArray(d.coverImages) ? d.coverImages.map((x) => String(x || '').trim()).filter(Boolean) : []
  return success({
    name: String(d.name || '').trim(),
    logo: String(d.logo || '').trim(),
    description: String(d.description || '').trim(),
    announcement: String(d.announcement || '').trim(),
    banner: String(d.banner || '').trim(),
    pickupPoint: String(d.pickupPoint || '').trim(),
    contactPhone: String(d.contactPhone || '').trim(),
    businessOpen: d.businessOpen !== false,
    businessHoursStart: String(d.businessHoursStart || '09:00').trim() || '09:00',
    businessHoursEnd: String(d.businessHoursEnd || '18:00').trim() || '18:00',
    coverImages: coverImages.slice(0, 6)
  })
}

/**
 * 店铺设置写：与 getShopSettings 字段对齐
 */
async function updateShopSettings(openid, event) {
  const merchantId = String(event?.merchantId || '').trim()
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该店铺')

  const name = normalizeText(event?.name, 60)
  if (!name) return fail(422, '店铺名称不能为空')

  const description = normalizeText(event?.description, 200)
  const announcement = normalizeText(event?.announcement, 500)
  const pickupPoint = normalizeText(event?.pickupPoint, 200)
  const phone = normalizePhone(event?.contactPhone)
  const logo = normalizeMediaUrl(event?.logo, 512)
  const banner = normalizeMediaUrl(event?.banner, 512)
  const businessOpen = event?.businessOpen !== false
  const businessHoursStart = normalizeTimeHHmm(event?.businessHoursStart, '09:00')
  const businessHoursEnd = normalizeTimeHHmm(event?.businessHoursEnd, '18:00')
  const coverImages = normalizeCoverImages(event?.coverImages)

  const data = {
    name,
    description,
    announcement,
    pickupPoint,
    contactPhone: phone,
    logo,
    banner,
    businessOpen,
    businessHoursStart,
    businessHoursEnd,
    coverImages,
    updateTime: new Date()
  }

  try {
    await db.collection('merchants').doc(merchantId).update({ data })
  } catch (err) {
    const msg = String(err?.message || err?.errMsg || '')
    if (msg.includes('not exist') || msg.includes('不存在') || msg.includes('NOT_FOUND')) {
      return fail(404, '店铺不存在')
    }
    console.error('updateShopSettings', err)
    return fail(500, '保存失败')
  }
  return success({ ok: true })
}

function isChineseDepartment(value) {
  return /^[\u4e00-\u9fa5·（）()\s]{2,30}$/.test(String(value || '').trim())
}

function isValidSettlementAccount(type, account) {
  const value = String(account || '').trim()
  if (!value) return false
  if (type === 'bank') return /^\d{10,30}$/.test(value)
  if (type === 'wechat') return /^[a-zA-Z][-_a-zA-Z0-9]{5,19}$/.test(value)
  return /^1\d{10}$/.test(value) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

function isSimpleDescription(text) {
  const value = String(text || '').trim()
  if (value.length < 6) return true
  const pure = value.replace(/[\s\W_]+/g, '').toLowerCase()
  if (pure.length < 4) return true
  return /^(.)\1{2,}$/.test(pure)
}

async function ensureCollection(name) {
  await db.collection(name).limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection(name)
      return
    }
    throw new Error(`集合不存在，请先创建: ${name}`)
  })
}

/** 解析自然日边界（东八区），与小程序「今日」日历对齐 */
function shanghaiDayBoundsFromDateKey(dateKey) {
  const key = String(dateKey || '').trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return null
  const start = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00+08:00`)
  const end = new Date(`${m[1]}-${m[2]}-${m[3]}T23:59:59.999+08:00`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null
  return { start, end }
}

function todayDateKeyShanghai() {
  const s = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })
  return String(s || '').trim()
}

/**
 * 商户工作台：当日已完成退款笔数（订单 + 预约），以 refundTime 落在该自然日为准。
 */
async function getDashboardTodayRefundCount(openid, event) {
  const merchantId = normalizeMerchantId(String(event?.merchantId || ''))
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该店铺数据')

  const dateKeyRaw = String(event?.dateKey || '').trim()
  const dateKey = dateKeyRaw || todayDateKeyShanghai()
  const bounds = shanghaiDayBoundsFromDateKey(dateKey)
  if (!bounds) return fail(422, 'dateKey 须为 YYYY-MM-DD')

  await ensureCollection('orders')
  await ensureCollection('bookings')

  const { start, end } = bounds
  const refundTimeCond = _.and(_.gte(start), _.lte(end))

  const [orderCnt, bookingCnt] = await Promise.all([
    db
      .collection('orders')
      .where({
        merchantId,
        paymentStatus: 'refunded',
        refundTime: refundTimeCond
      })
      .count()
      .catch(() => ({ total: 0 })),
    db
      .collection('bookings')
      .where({
        merchantId,
        paymentStatus: 'refunded',
        refundTime: refundTimeCond
      })
      .count()
      .catch(() => ({ total: 0 }))
  ])

  const todayRefundCount =
    Number((orderCnt && orderCnt.total) || 0) + Number((bookingCnt && bookingCnt.total) || 0)
  return success({ todayRefundCount, dateKey })
}

/**
 * 用户端店铺资料（含粉丝数、当前用户是否已关注）
 */
function normalizeMerchantIdInput(value) {
  return String(value || '').trim().slice(0, 128)
}

/**
 * 云函数内 db.add 不会自动写入 _openid，关注记录必须显式存用户标识。
 * 使用自定义字段 openid；查询时用 or 兼容极少数可能带 _openid 的旧数据。
 */
function followUserMatch(openid) {
  return _.or([{ openid }, { _openid: openid }])
}

function followWhereUserAndMerchant(openid, merchantId) {
  return _.and([{ merchantId }, followUserMatch(openid)])
}

function isApprovedMerchantStatus(status) {
  return String(status || '').trim().toLowerCase() === 'approved'
}

function buildPublicMerchantEmpty() {
  return {
    name: '',
    logo: '',
    description: '',
    announcement: '',
    banner: '',
    rating: 0,
    shopRating: 0,
    shopReviewCount: 0,
    isCertified: false,
    followerCount: 0,
    following: false
  }
}

async function getByIdForShop(openid, event) {
  const merchantId = normalizeMerchantIdInput(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  const docRes = await db.collection('merchants').doc(merchantId).get().catch(() => null)
  const d = docRes && docRes.data ? docRes.data : null
  if (!d) {
    return success(buildPublicMerchantEmpty())
  }
  // 用户侧仅展示已开通店铺，停用店铺对外按“不可见”处理
  if (!isApprovedMerchantStatus(d.status)) {
    return success(buildPublicMerchantEmpty())
  }
  let following = false
  if (openid) {
    await ensureCollection('merchant_follows')
    const f = await db
      .collection('merchant_follows')
      .where(followWhereUserAndMerchant(openid, merchantId))
      .limit(1)
      .get()
      .catch(() => ({ data: [] }))
    following = Boolean(f.data && f.data.length > 0)
  }
  return success({
    name: String(d.name || '').trim(),
    logo: String(d.logo || '').trim(),
    description: String(d.description || '').trim(),
    announcement: String(d.announcement || '').trim(),
    banner: String(d.banner || '').trim(),
    rating: Number(d.rating || 0),
    /** 来自用户评价写时扩散；与 rating（运营/兼容字段）分离 */
    shopRating: Number(d.shopRating != null ? d.shopRating : 0),
    shopReviewCount: Number(d.shopReviewCount || 0),
    isCertified: d.isCertified === true,
    followerCount: Number(d.followerCount || 0),
    following
  })
}

/** 首页/逛店铺：公开店铺列表（无需登录），仅返回已通过审核的店铺 */
const DEFAULT_HOME_SHOP_LOGO = 'https://dummyimage.com/200x200/e8ecf1/8899aa&text=%E5%BA%97'

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function listMerchantsForHome(event) {
  const pageSize = Math.min(50, Math.max(1, Number(event.pageSize || 20)))
  const page = Math.max(1, Number(event.page || 1))
  const keyword = String(event.keyword || '')
    .trim()
    .slice(0, 50)
  const approvedWhere = _.or([
    // 规范：已开通
    { status: 'approved' },
    // 兼容历史：未写 status 的老数据默认视为可见
    { status: _.exists(false) },
    // 兼容少量脏数据
    { status: '' }
  ])
  let query = db.collection('merchants').where(approvedWhere)
  if (keyword) {
    // approvedWhere 为 command（不可展开），需用 and 组合条件
    query = db.collection('merchants').where(_.and([
      approvedWhere,
      {
        name: db.RegExp({
          regexp: escapeRegExp(keyword),
          options: 'i'
        })
      }
    ]))
  }
  const skip = (page - 1) * pageSize

  const countRes = await query.count().catch(() => ({ total: 0 }))
  const total = Number(countRes.total || 0)

  let listRes = null
  try {
    // 优先用 updateTime 排序（更符合“最近更新店铺”展示）
    listRes = await query
      .orderBy('updateTime', 'desc')
      .skip(skip)
      .limit(pageSize)
      .field({
        _id: true,
        name: true,
        logo: true,
        isCertified: true,
        rating: true,
        shopRating: true,
        categoryName: true,
        shopCategory: true,
        updateTime: true,
        createTime: true
      })
      .get()
  } catch (e) {
    // 降级：部分环境/索引不满足时用 createTime
    listRes = await query
      .orderBy('createTime', 'desc')
      .skip(skip)
      .limit(pageSize)
      .field({
        _id: true,
        name: true,
        logo: true,
        isCertified: true,
        rating: true,
        shopRating: true,
        categoryName: true,
        shopCategory: true,
        updateTime: true,
        createTime: true
      })
      .get()
      .catch(() => ({ data: [] }))
  }

  const rows = (listRes && listRes.data) ? listRes.data : []
  const list = rows.map((m) => {
    const logo = normalizeMediaUrl(m.logo, 512)
    // 首页卡片：评分与品类标签（品类可为空，由小程序端根据店名兜底）
    const shopRating = Number(m.shopRating != null ? m.shopRating : m.rating) || 0
    const categoryLabel = String(m.categoryName || m.shopCategory || '').trim()
    return {
      merchantId: String(m._id),
      name: String(m.name || '').trim() || '未命名店铺',
      logo: logo || DEFAULT_HOME_SHOP_LOGO,
      isCertified: m.isCertified === true,
      shopRating,
      categoryLabel
    }
  })
  const hasMore = skip + list.length < total
  return success({ list, total, page, pageSize, hasMore })
}

/** 轻量刷新关注状态与粉丝数（用于 onShow） */
async function checkFollow(openid, event) {
  const merchantId = normalizeMerchantIdInput(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  const mDoc = await db.collection('merchants').doc(merchantId).get().catch(() => null)
  const approved = !!(mDoc && mDoc.data && isApprovedMerchantStatus(mDoc.data.status))
  const followerCount = approved ? Number(mDoc.data.followerCount || 0) : 0
  if (!openid) return success({ following: false, followerCount })
  if (!approved) return success({ following: false, followerCount: 0 })
  await ensureCollection('merchant_follows')
  const f = await db
    .collection('merchant_follows')
    .where(followWhereUserAndMerchant(openid, merchantId))
    .limit(1)
    .get()
    .catch(() => ({ data: [] }))
  return success({ following: Boolean(f.data && f.data.length > 0), followerCount })
}

async function followMerchant(openid, event) {
  const merchantId = normalizeMerchantIdInput(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  const mDoc = await db.collection('merchants').doc(merchantId).get().catch(() => null)
  if (!mDoc || !mDoc.data) return fail(404, '店铺不存在')
  if (!isApprovedMerchantStatus(mDoc.data.status)) return fail(422, '店铺已停用，暂不可关注')
  await ensureCollection('merchant_follows')
  const exist = await db
    .collection('merchant_follows')
    .where(followWhereUserAndMerchant(openid, merchantId))
    .limit(1)
    .get()
  if (exist.data && exist.data.length) {
    const fc = Number(mDoc.data.followerCount || 0)
    return success({ following: true, followerCount: fc })
  }
  await db.collection('merchant_follows').add({
    data: {
      openid,
      merchantId,
      createdAt: db.serverDate()
    }
  })
  try {
    await db.collection('merchants').doc(merchantId).update({
      data: {
        followerCount: _.inc(1),
        updateTime: new Date()
      }
    })
  } catch (err) {
    console.error('followMerchant inc', err)
  }
  const after = await db.collection('merchants').doc(merchantId).get().catch(() => null)
  const followerCount = after && after.data ? Number(after.data.followerCount || 0) : Number(mDoc.data.followerCount || 0) + 1
  return success({ following: true, followerCount })
}

async function unfollowMerchant(openid, event) {
  const merchantId = normalizeMerchantIdInput(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  await ensureCollection('merchant_follows')
  const exist = await db.collection('merchant_follows').where(followWhereUserAndMerchant(openid, merchantId)).get()
  const rows = (exist && exist.data) || []
  if (!rows.length) {
    const mDoc = await db.collection('merchants').doc(merchantId).get().catch(() => null)
    const followerCount = mDoc && mDoc.data ? Number(mDoc.data.followerCount || 0) : 0
    return success({ following: false, followerCount })
  }
  for (const row of rows) {
    await db.collection('merchant_follows').doc(row._id).remove().catch(() => {})
  }
  try {
    await db.collection('merchants').doc(merchantId).update({
      data: {
        followerCount: _.inc(-1),
        updateTime: new Date()
      }
    })
  } catch (err) {
    console.error('unfollowMerchant inc', err)
  }
  const after = await db.collection('merchants').doc(merchantId).get().catch(() => null)
  let followerCount = after && after.data ? Number(after.data.followerCount || 0) : 0
  if (followerCount < 0) {
    followerCount = 0
    await db.collection('merchants').doc(merchantId).update({ data: { followerCount: 0 } }).catch(() => {})
  }
  return success({ following: false, followerCount })
}

/** 我的关注列表（分页） */
async function getMyFollowedMerchants(openid, event) {
  const page = Math.max(1, Number(event.page || 1))
  const pageSize = Math.min(50, Math.max(1, Number(event.pageSize || 20)))
  await ensureCollection('merchant_follows')
  const whereUser = followUserMatch(openid)
  const countRes = await db.collection('merchant_follows').where(whereUser).count().catch(() => ({ total: 0 }))
  const total = Number(countRes.total || 0)
  let fr = { data: [] }
  try {
    fr = await db
      .collection('merchant_follows')
      .where(whereUser)
      .orderBy('createdAt', 'desc')
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .get()
  } catch (err) {
    const msg = String(err?.message || err?.errMsg || '')
    if (msg.includes('order') || msg.includes('index') || msg.includes('-502005')) {
      fr = await db
        .collection('merchant_follows')
        .where(whereUser)
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .get()
    } else {
      throw err
    }
  }
  const rows = (fr && fr.data) || []
  const ids = rows.map((r) => normalizeMerchantIdInput(r.merchantId)).filter(Boolean)
  if (!ids.length) {
    return success({ list: [], total, page, pageSize, hasMore: false })
  }
  const mList = []
  for (const chunk of chunkArray(ids, 20)) {
    const mr = await db
      .collection('merchants')
      .where({ _id: _.in(chunk) })
      .get()
      .catch(() => ({ data: [] }))
    mList.push(...(mr.data || []))
  }
  const map = new Map(mList.map((m) => [String(m._id), m]))
  const list = ids
    .map((id) => {
      const m = map.get(id)
      if (!m) return null
      if (!isApprovedMerchantStatus(m.status)) return null
      return {
        merchantId: id,
        name: String(m.name || '').trim() || '店铺',
        logo: String(m.logo || '').trim(),
        followerCount: Number(m.followerCount || 0)
      }
    })
    .filter(Boolean)
  const hasMore = page * pageSize < total
  return success({ list, total, page, pageSize, hasMore })
}

/**
 * 汇总当前用户可管理的店铺：已审核通过的店主店铺 + user_shop_relations 绑定店铺（去重）
 */
async function listAccessibleShops(openid) {
  await ensureCollection('user_shop_relations')
  const ownerRes = await db.collection('merchants')
    .where({ ownerOpenid: openid, status: 'approved' })
    .get()
    .catch(() => null)
  const ownerRows = (ownerRes && ownerRes.data) || []
  const relRes = await db.collection('user_shop_relations')
    .where({ _openid: openid, status: 'active' })
    .get()
    .catch(() => null)
  const relRows = (relRes && relRes.data) || []
  const seen = new Set()
  const shops = []
  for (const m of ownerRows) {
    const id = String(m._id || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    shops.push({
      merchantId: id,
      merchantName: String(m.name || '').trim() || id,
      shopRole: 'owner'
    })
  }
  const relNeedIds = []
  for (const r of relRows) {
    const id = String(r.merchantId || '')
    if (!id || seen.has(id)) continue
    relNeedIds.push(id)
  }
  const uniqRel = [...new Set(relNeedIds)]
  const merchantById = {}
  for (const part of chunkArray(uniqRel, 10)) {
    const mRes = await db.collection('merchants')
      .where({ _id: _.in(part) })
      .get()
      .catch(() => null)
    for (const m of (mRes && mRes.data) || []) {
      merchantById[String(m._id)] = m
    }
  }
  for (const r of relRows) {
    const id = String(r.merchantId || '')
    if (!id || seen.has(id)) continue
    const m = merchantById[id]
    if (!m || String(m.status || '') !== 'approved') continue
    seen.add(id)
    const role = String(r.relationRole || r.shopRole || 'staff').trim() || 'staff'
    shops.push({
      merchantId: id,
      merchantName: String(m.name || '').trim() || id,
      shopRole: role
    })
  }
  return shops
}

async function getLatestApplication(openid) {
  const res = await db.collection('merchant_applications')
    .where({ applicantOpenid: openid })
    .orderBy('createTime', 'desc')
    .limit(1)
    .get()
    .catch(() => null)
  return res && res.data && res.data.length > 0 ? res.data[0] : null
}

/**
 * 管理员：校验 users.role === admin
 */
async function assertAdmin(openid) {
  await ensureCollection('users')
  const uRes = await db.collection('users').where({ _openid: openid }).limit(1).get().catch(() => null)
  const u = uRes && uRes.data && uRes.data[0]
  if (!u || String(u.role || '') !== 'admin') return null
  return u
}

function normalizeOwnerOpenid(value) {
  const s = String(value || '').trim()
  if (!s || s.length < 8 || s.length > 128) return ''
  return s
}

/** 经营范围：数组或逗号/分号分隔 */
function normalizeBusinessScopeInput(raw) {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 20)
  }
  const s = String(raw || '').trim()
  if (!s) return []
  return s.split(/[,，;；]/).map((x) => x.trim()).filter(Boolean).slice(0, 20)
}

/**
 * 解析店主：优先 ownerOpenid；否则 users._id
 */
async function resolveOwnerForCreate(event) {
  const direct = normalizeOwnerOpenid(event?.ownerOpenid)
  if (direct) return { ownerOpenid: direct, source: 'openid' }
  const userDocId = String(event?.ownerUserDocId || '').trim()
  if (userDocId) {
    const d = await db.collection('users').doc(userDocId).get().catch(() => null)
    const u = d && d.data
    const oid = u && String(u._openid || '').trim()
    if (!oid) return { err: 'users 文档不存在或未包含 _openid' }
    return { ownerOpenid: oid, source: 'userDoc' }
  }
  return {
    err: '请填写店主微信 openid，或 ownerUserDocId（users 集合 _id）'
  }
}

async function ensureUserRowForOwner(ownerOpenid) {
  const r = await db.collection('users').where({ _openid: ownerOpenid }).limit(1).get().catch(() => null)
  const u = r && r.data && r.data[0]
  if (!u) return { ok: false, message: '店主需先使用小程序登录至少一次，以创建 users 档案' }
  return { ok: true, user: u }
}

function maskOpenid(oid) {
  const s = String(oid || '')
  if (s.length <= 8) return '***'
  return `${s.slice(0, 4)}***${s.slice(-4)}`
}

/**
 * 线下审核通过后：创建店铺并开通（approved + 绑定店主 + user_shop_relations + 同步 users.role）
 */
async function adminCreateAndOpenShop(adminOpenid, event) {
  const name = normalizeText(event?.name, 60)
  if (!name) return fail(422, '店铺名称不能为空')

  const clientRequestId = normalizeText(event?.clientRequestId, 80)
  if (clientRequestId) {
    await ensureCollection('merchant_admin_idempotency')
    const dup = await db
      .collection('merchant_admin_idempotency')
      .where({ clientRequestId })
      .limit(1)
      .get()
      .catch(() => null)
    const row = dup && dup.data && dup.data[0]
    if (row && row.merchantId) {
      return success({ merchantId: String(row.merchantId), duplicate: true, message: '该请求已处理过' })
    }
  }

  const resolved = await resolveOwnerForCreate(event)
  if (resolved.err) return fail(422, resolved.err)
  const ownerOpenid = resolved.ownerOpenid

  const uCheck = await ensureUserRowForOwner(ownerOpenid)
  if (!uCheck.ok) return fail(422, uCheck.message)

  const description = normalizeText(event?.description, 2000)
  const pickupPoint = normalizeText(event?.pickupPoint, 200)
  const phone = normalizePhone(event?.contactPhone)
  const wechat = normalizeText(event?.contactWechat, 40)
  const businessScope = normalizeBusinessScopeInput(event?.businessScope)
  const categoryIds = Array.isArray(event?.categoryIds) ? event.categoryIds.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 20) : []

  const now = db.serverDate()
  const logo = normalizeMediaUrl(event?.logo, 512)
  const banner = normalizeMediaUrl(event?.banner, 512)

  const merchantDoc = {
    ownerOpenid,
    userId: ownerOpenid,
    name,
    description,
    businessScope,
    categoryIds,
    contactPhone: phone,
    contactWechat: wechat,
    pickupPoint,
    logo,
    banner,
    isCertified: true,
    status: 'approved',
    announcement: '',
    rating: 0,
    shopRating: 0,
    shopReviewCount: 0,
    followerCount: 0,
    productCount: 0,
    orderCount: 0,
    businessOpen: true,
    businessHoursStart: '09:00',
    businessHoursEnd: '18:00',
    coverImages: [],
    createTime: now,
    updateTime: now,
    approveTime: now
  }

  const user = uCheck.user
  let merchantIdOut = ''

  try {
    await db.runTransaction(async (transaction) => {
      const addRes = await transaction.collection('merchants').add({ data: merchantDoc })
      merchantIdOut = String((addRes && addRes._id) || '')
      if (!merchantIdOut) throw new Error('店铺创建失败')

      const relRes = await transaction
        .collection('user_shop_relations')
        .where({ _openid: ownerOpenid, merchantId: merchantIdOut })
        .limit(1)
        .get()
      const relRows = (relRes && relRes.data) || []
      const relPayload = {
        _openid: ownerOpenid,
        merchantId: merchantIdOut,
        status: 'active',
        relationRole: 'owner',
        shopRole: 'owner',
        updateTime: now
      }
      if (relRows.length) {
        await transaction.collection('user_shop_relations').doc(relRows[0]._id).update({ data: relPayload })
      } else {
        await transaction.collection('user_shop_relations').add({
          data: { ...relPayload, createTime: now }
        })
      }

      const role = String(user.role || '')
      if (role !== 'admin' && role !== 'merchant') {
        await transaction.collection('users').doc(user._id).update({
          data: { role: 'merchant', updateTime: now }
        })
      }
    })
  } catch (err) {
    console.error('[merchant] adminCreateAndOpenShop 事务失败', err)
    const msg = String(err && err.message ? err.message : err)
    if (msg.includes('店铺创建失败')) return fail(500, msg)
    return fail(500, '开通失败，请稍后重试')
  }

  if (clientRequestId) {
    try {
      await db.collection('merchant_admin_idempotency').add({
        data: {
          clientRequestId,
          merchantId: merchantIdOut,
          adminOpenid,
          createTime: db.serverDate()
        }
      })
    } catch (e) {
      console.error('[merchant] idempotency 记录失败（可忽略）', e)
    }
  }

  try {
    await ensureCollection('merchant_admin_logs')
    await db.collection('merchant_admin_logs').add({
      data: {
        action: 'create_and_open_shop',
        adminOpenid,
        merchantId: merchantIdOut,
        ownerMasked: maskOpenid(ownerOpenid),
        clientRequestId: clientRequestId || '',
        createTime: db.serverDate()
      }
    })
  } catch (e) {
    console.error('[merchant] admin log 失败', e)
  }

  return success({ merchantId: merchantIdOut })
}

/** 管理端店铺列表（分页、关键字搜店名） */
async function adminListShops(event) {
  const pageSize = Math.min(50, Math.max(1, Number(event.pageSize || 20)))
  const page = Math.max(1, Number(event.page || 1))
  const keyword = String(event.keyword || '')
    .trim()
    .slice(0, 50)
  const statusFilter = String(event.statusFilter || 'all').trim()

  let rows = []
  try {
    let q = db.collection('merchants')
    if (keyword) {
      q = q.where({
        name: db.RegExp({
          regexp: escapeRegExp(keyword),
          options: 'i'
        })
      })
    }
    const res = await q.orderBy('createTime', 'desc').limit(500).get()
    rows = (res && res.data) || []
  } catch (e) {
    const all = await db.collection('merchants').limit(500).get().catch(() => ({ data: [] }))
    rows = (all && all.data) || []
    if (keyword) {
      const low = keyword.toLowerCase()
      rows = rows.filter((m) => String(m.name || '').toLowerCase().includes(low))
    }
  }

  if (statusFilter === 'approved') {
    rows = rows.filter((m) => !m.status || String(m.status || '').toLowerCase() === 'approved')
  } else if (statusFilter === 'suspended') {
    rows = rows.filter((m) => String(m.status || '').toLowerCase() === 'suspended')
  }

  rows.sort((a, b) => {
    const ta = new Date(a.updateTime || a.createTime || 0).getTime()
    const tb = new Date(b.updateTime || b.createTime || 0).getTime()
    return tb - ta
  })
  const total = rows.length
  const skip = (page - 1) * pageSize
  const sliced = rows.slice(skip, skip + pageSize)
  const list = sliced.map((m) => ({
    merchantId: String(m._id),
    name: String(m.name || '').trim() || '未命名',
    status: String(m.status || 'approved'),
    ownerMasked: maskOpenid(m.ownerOpenid),
    contactPhone: String(m.contactPhone || ''),
    pickupPoint: String(m.pickupPoint || ''),
    updateTime: m.updateTime || m.createTime || ''
  }))
  const hasMore = skip + sliced.length < total
  return success({ list, total, page, pageSize, hasMore })
}

/** 管理端：停用店铺（非物理删除） */
async function adminSuspendShop(adminOpenid, event) {
  const merchantId = normalizeMerchantIdInput(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  const now = db.serverDate()
  try {
    await db.collection('merchants').doc(merchantId).update({
      data: {
        status: 'suspended',
        updateTime: now
      }
    })
  } catch (err) {
    const msg = String(err?.message || err?.errMsg || '')
    if (msg.includes('not exist') || msg.includes('不存在') || msg.includes('NOT_FOUND')) {
      return fail(404, '店铺不存在')
    }
    console.error('adminSuspendShop', err)
    return fail(500, '操作失败')
  }
  try {
    await ensureCollection('merchant_admin_logs')
    await db.collection('merchant_admin_logs').add({
      data: {
        action: 'suspend_shop',
        adminOpenid,
        merchantId,
        createTime: db.serverDate()
      }
    })
  } catch (e) {
    console.error('[merchant] admin log', e)
  }
  return success({ ok: true })
}

/** 管理端：恢复店铺营业 */
async function adminResumeShop(adminOpenid, event) {
  const merchantId = normalizeMerchantIdInput(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  const now = db.serverDate()
  try {
    await db.collection('merchants').doc(merchantId).update({
      data: {
        status: 'approved',
        updateTime: now,
        approveTime: now
      }
    })
  } catch (err) {
    const msg = String(err?.message || err?.errMsg || '')
    if (msg.includes('not exist') || msg.includes('不存在') || msg.includes('NOT_FOUND')) {
      return fail(404, '店铺不存在')
    }
    console.error('adminResumeShop', err)
    return fail(500, '操作失败')
  }
  try {
    await ensureCollection('merchant_admin_logs')
    await db.collection('merchant_admin_logs').add({
      data: {
        action: 'resume_shop',
        adminOpenid,
        merchantId,
        createTime: db.serverDate()
      }
    })
  } catch (e) {
    console.error('[merchant] admin log', e)
  }
  return success({ ok: true })
}

function buildApplicationView(doc) {
  if (!doc) return null
  const identityInfo = doc.identityInfo || {}
  const operationInfo = doc.operationInfo || {}
  const managementInfo = doc.managementInfo || {}
  return {
    _id: doc._id,
    status: doc.status || 'pending',
    merchantId: doc.merchantId || '',
    merchantName: doc.merchantName || operationInfo.merchantName || '',
    contactPhone: doc.contactPhone || identityInfo.contactPhone || '',
    contactWechat: doc.contactWechat || identityInfo.contactWechat || '',
    pickupPoint: doc.pickupPoint || operationInfo.pickupPoint || '',
    businessScope: doc.businessScope || operationInfo.businessScope || [],
    description: doc.description || operationInfo.description || '',
    identityInfo,
    operationInfo,
    managementInfo,
    rejectReason: doc.rejectReason || '',
    reviewBy: doc.reviewBy || '',
    createTime: doc.createTime || '',
    updateTime: doc.updateTime || '',
    reviewTime: doc.reviewTime || ''
  }
}

exports.main = async (event) => {
  const action = String(event?.action || '')
  const wxContext = cloud.getWXContext()
  const openid = wxContext.OPENID || ''

  try {
    await ensureCollection('merchant_applications')
    await ensureCollection('merchants')
    await ensureCollection('user_shop_relations')

    /** 无需登录也可读店铺资料；未登录时 following 恒为 false */
    if (action === 'getById') {
      return await getByIdForShop(openid, event)
    }
    if (action === 'listForHome') {
      return await listMerchantsForHome(event)
    }
    if (action === 'checkFollow') {
      return await checkFollow(openid, event)
    }

    if (!openid) return fail(401, '未登录')

    await ensureCollection('merchant_follows')

    if (action === 'followMerchant') {
      return await followMerchant(openid, event)
    }
    if (action === 'unfollowMerchant') {
      return await unfollowMerchant(openid, event)
    }
    if (action === 'getMyFollowedMerchants') {
      return await getMyFollowedMerchants(openid, event)
    }

    if (action === 'apply') {
      return fail(422, '线上入驻申请已下线，请联系管理员线下申请开通')
    }

    if (action === 'getMyApplication') {
      return success({ application: null, message: '线上入驻申请已下线，请线下联系管理员' })
    }

    if (action === 'getMyMerchantAccess') {
      const shops = await listAccessibleShops(openid)
      if (shops.length > 0) {
        const first = shops[0]
        return success({
          canEnterMerchant: true,
          status: 'approved',
          merchantId: first.merchantId,
          merchantName: first.merchantName || '',
          shops,
          defaultMerchantId: first.merchantId
        })
      }
      const uRes = await db.collection('users').where({ _openid: openid }).limit(1).get().catch(() => null)
      const u = uRes && uRes.data && uRes.data[0]
      if (String(u && u.role ? u.role : '') === 'merchant') {
        return success({
          canEnterMerchant: true,
          status: 'approved',
          merchantId: '',
          merchantName: '',
          shops: [],
          defaultMerchantId: '',
          message: '未绑定店铺时请在设置中填写商户ID'
        })
      }
      return success({
        canEnterMerchant: false,
        status: 'none',
        merchantId: '',
        rejectReason: '',
        shops: [],
        defaultMerchantId: ''
      })
    }

    if (action === 'getApplyList') {
      const uRes = await db.collection('users').where({ _openid: openid }).limit(1).get().catch(() => null)
      const u = uRes && uRes.data && uRes.data[0]
      if (String(u && u.role ? u.role : '') !== 'admin') {
        return fail(403, '无权操作，需管理员权限')
      }
      return success({ list: [], total: 0, page: 1, pageSize: 10, hasMore: false })
    }

    /** 管理后台：线下审核通过后手动创建并开通店铺 */
    if (action === 'adminCreateAndOpenShop') {
      const admin = await assertAdmin(openid)
      if (!admin) return fail(403, '无权操作，需管理员权限')
      await ensureCollection('merchant_admin_idempotency')
      await ensureCollection('merchant_admin_logs')
      return await adminCreateAndOpenShop(openid, event)
    }
    if (action === 'adminListShops') {
      const admin = await assertAdmin(openid)
      if (!admin) return fail(403, '无权操作，需管理员权限')
      return await adminListShops(event)
    }
    if (action === 'adminSuspendShop') {
      const admin = await assertAdmin(openid)
      if (!admin) return fail(403, '无权操作，需管理员权限')
      return await adminSuspendShop(openid, event)
    }
    if (action === 'adminResumeShop') {
      const admin = await assertAdmin(openid)
      if (!admin) return fail(403, '无权操作，需管理员权限')
      return await adminResumeShop(openid, event)
    }

    if (action === 'getShopSettings') {
      return await getShopSettings(openid, event)
    }

    if (action === 'getDashboardTodayRefundCount') {
      return await getDashboardTodayRefundCount(openid, event)
    }

    if (action === 'updateShopSettings') {
      return await updateShopSettings(openid, event)
    }

    if (action === 'review') {
      return fail(422, '线上申请审核已下线，请在管理员后台直接上架店铺')
    }

    return fail(422, '无效的 action')
  } catch (error) {
    console.error('[merchant] 执行失败', error)
    return fail(500, `执行失败: ${error.message || '未知错误'}`)
  }
}
