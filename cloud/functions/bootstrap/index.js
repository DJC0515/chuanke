const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

function omitIdField(doc) {
  const cloned = { ...(doc || {}) }
  delete cloned._id
  return cloned
}

function isCollectionNotExistsError(error) {
  const msg = String(error?.errMsg || error?.message || '')
  return msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
}

function toTimeMs(raw) {
  if (!raw) return 0
  try {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0
    if (typeof raw === 'string') {
      const ms = Date.parse(raw.replace(/-/g, '/'))
      return Number.isFinite(ms) ? ms : 0
    }
    if (raw instanceof Date) {
      const ms = raw.getTime()
      return Number.isFinite(ms) ? ms : 0
    }
    if (typeof raw === 'object' && raw.$date) {
      const ms = Date.parse(String(raw.$date))
      return Number.isFinite(ms) ? ms : 0
    }
    return 0
  } catch (error) {
    return 0
  }
}

function paymentStatusScore(status) {
  const s = String(status || '').trim().toLowerCase()
  if (s === 'success' || s === 'refunded') return 100
  if (s === 'refund_processing') return 90
  if (s === 'notify_success_received') return 80
  if (s === 'notify_received') return 70
  if (s === 'pending' || s === 'mock_pending') return 60
  if (s === 'failed') return 20
  return 10
}

function comparePaymentTransactionForKeep(a, b) {
  const as = paymentStatusScore(a?.status)
  const bs = paymentStatusScore(b?.status)
  if (as !== bs) return bs - as

  const aTx = String(a?.transactionId || '').trim()
  const bTx = String(b?.transactionId || '').trim()
  if (!!aTx !== !!bTx) return aTx ? -1 : 1

  const aPrepay = String(a?.prepayId || '').trim()
  const bPrepay = String(b?.prepayId || '').trim()
  if (!!aPrepay !== !!bPrepay) return aPrepay ? -1 : 1

  const aUpdate = toTimeMs(a?.updateTime)
  const bUpdate = toTimeMs(b?.updateTime)
  if (aUpdate !== bUpdate) return bUpdate - aUpdate

  const aCreate = toTimeMs(a?.createTime)
  const bCreate = toTimeMs(b?.createTime)
  if (aCreate !== bCreate) return bCreate - aCreate

  return String(a?._id || '').localeCompare(String(b?._id || ''))
}

async function loadCollectionRows(collectionName, where = {}) {
  const rows = []
  let skip = 0
  const pageSize = 200
  while (true) {
    const res = await db.collection(collectionName)
      .where(where)
      .field({
        _id: true,
        outTradeNo: true,
        status: true,
        transactionId: true,
        prepayId: true,
        createTime: true,
        updateTime: true
      })
      .skip(skip)
      .limit(pageSize)
      .get()
      .catch(() => ({ data: [] }))
    const list = Array.isArray(res.data) ? res.data : []
    if (!list.length) break
    rows.push(...list)
    if (list.length < pageSize) break
    skip += list.length
  }
  return rows
}

/**
 * 清理 payment_transactions 中 outTradeNo 重复数据
 * - dryRun=true：仅预览，不删除
 * - dryRun=false：执行删除
 * - 支持仅清理指定 outTradeNo
 */
async function runDedupePaymentTransactionsByOutTradeNo(event) {
  await ensureRequiredCollections(['payment_transactions'])
  const dryRun = event?.dryRun !== false
  const onlyOutTradeNo = String(event?.outTradeNo || '').trim()
  const maxGroups = Math.max(1, Math.min(200, Number(event?.maxGroups || 50)))

  const where = onlyOutTradeNo ? { outTradeNo: onlyOutTradeNo } : {}
  const rows = await loadCollectionRows('payment_transactions', where)
  const grouped = rows.reduce((acc, row) => {
    const key = String(row?.outTradeNo || '').trim()
    if (!key) return acc
    if (!acc[key]) acc[key] = []
    acc[key].push(row)
    return acc
  }, {})

  const duplicatedKeys = Object.keys(grouped).filter((key) => (grouped[key] || []).length > 1)
  const detail = []
  const removeIds = []
  for (const outTradeNo of duplicatedKeys) {
    const docs = (grouped[outTradeNo] || []).slice().sort(comparePaymentTransactionForKeep)
    const keep = docs[0]
    const drop = docs.slice(1)
    removeIds.push(...drop.map((d) => String(d._id || '')).filter(Boolean))
    if (detail.length < maxGroups) {
      detail.push({
        outTradeNo,
        total: docs.length,
        keepId: String(keep?._id || ''),
        keepStatus: String(keep?.status || ''),
        dropIds: drop.map((d) => String(d?._id || '')),
        dropStatuses: drop.map((d) => String(d?.status || ''))
      })
    }
  }

  let removed = 0
  if (!dryRun && removeIds.length) {
    removed = await removeByIds('payment_transactions', removeIds)
  }

  return {
    message: dryRun ? '预览完成（未删除数据）' : '去重完成',
    dryRun,
    onlyOutTradeNo,
    scanned: rows.length,
    duplicateGroupCount: duplicatedKeys.length,
    duplicateDocCount: removeIds.length,
    removed,
    previewGroupCount: detail.length,
    groups: detail
  }
}

/**
 * 生成演示商户数据
 * @returns {Array<object>}
 */
function buildMerchants() {
  const now = db.serverDate()
  return [
    {
      _id: 'merchant_demo_001',
      userId: 'user_demo_merchant_001',
      name: '创艺工坊',
      logo: 'https://dummyimage.com/200x200/4a90e2/ffffff&text=Shop1',
      banner: 'https://dummyimage.com/750x300/4a90e2/ffffff&text=Banner1',
      description: '主营校园文创与手作礼品',
      businessScope: ['文创', '手工艺品'],
      categoryIds: ['cultural', 'daily'],
      contactPhone: '13900000001',
      contactWechat: 'maker_demo_001',
      pickupPoint: '创业园A区12号',
      isCertified: true,
      status: 'approved',
      rejectReason: '',
      announcement: '欢迎来到创艺工坊',
      rating: 4.8,
      productCount: 2,
      orderCount: 56,
      createTime: now,
      updateTime: now,
      approveTime: now
    },
    {
      _id: 'merchant_demo_002',
      userId: 'user_demo_merchant_002',
      name: '优品百货',
      logo: 'https://dummyimage.com/200x200/7ab6ff/ffffff&text=Shop2',
      banner: 'https://dummyimage.com/750x300/7ab6ff/ffffff&text=Banner2',
      description: '校园生活日用品与学习用品',
      businessScope: ['百货', '学习用品'],
      categoryIds: ['daily', 'study'],
      contactPhone: '13900000002',
      contactWechat: 'maker_demo_002',
      pickupPoint: '图书馆东门驿站',
      isCertified: false,
      status: 'approved',
      rejectReason: '',
      announcement: '下午四点统一出货',
      rating: 4.6,
      productCount: 1,
      orderCount: 28,
      createTime: now,
      updateTime: now,
      approveTime: now
    }
  ]
}

/**
 * 生成演示商品数据
 * @returns {Array<object>}
 */
function buildProducts() {
  const now = db.serverDate()
  return [
    {
      _id: 'prod_demo_001',
      merchantId: 'merchant_demo_001',
      categoryId: 'cultural',
      name: '手工明信片',
      subtitle: '校园风景手绘系列',
      images: [
        'https://dummyimage.com/600x400/4a90e2/ffffff&text=Postcard1',
        'https://dummyimage.com/600x400/6ea8ef/ffffff&text=Postcard2'
      ],
      price: 1500,
      originalPrice: 2000,
      stock: 200,
      description: '<p>原创手绘明信片，适合留念与赠送。</p>',
      status: 'on',
      rejectReason: '',
      pickupPoint: '创业园A区12号',
      salesCount: 42,
      rating: 4.9,
      reviewCount: 12,
      createTime: now,
      updateTime: now
    },
    {
      _id: 'prod_demo_002',
      merchantId: 'merchant_demo_001',
      categoryId: 'cultural',
      name: '校园徽章盲盒',
      subtitle: '随机款校园纪念徽章',
      images: [
        'https://dummyimage.com/600x400/4a90e2/ffffff&text=Badge1',
        'https://dummyimage.com/600x400/6ea8ef/ffffff&text=Badge2'
      ],
      price: 2900,
      originalPrice: 3900,
      stock: 120,
      description: '<p>每盒含1枚随机徽章，支持到店自提。</p>',
      status: 'on',
      rejectReason: '',
      pickupPoint: '创业园A区12号',
      salesCount: 17,
      rating: 4.7,
      reviewCount: 5,
      createTime: now,
      updateTime: now
    },
    {
      _id: 'prod_demo_003',
      merchantId: 'merchant_demo_002',
      categoryId: 'daily',
      name: '校园保温杯',
      subtitle: '304不锈钢，约500ml',
      images: [
        'https://dummyimage.com/600x400/7ab6ff/ffffff&text=Cup1',
        'https://dummyimage.com/600x400/99c7ff/ffffff&text=Cup2'
      ],
      price: 3900,
      originalPrice: 4900,
      stock: 80,
      description: '<p>适合日常学习和通勤使用，保温效果良好。</p>',
      status: 'on',
      rejectReason: '',
      pickupPoint: '图书馆东门驿站',
      salesCount: 31,
      rating: 4.6,
      reviewCount: 9,
      createTime: now,
      updateTime: now
    }
  ]
}

/**
 * 生成演示服务数据
 * @returns {Array<object>}
 */
function buildServices() {
  const now = db.serverDate()
  return [
    {
      _id: 'srv_demo_001',
      merchantId: 'merchant_demo_001',
      categoryId: 'cat_005',
      name: '海报设计',
      subtitle: '活动宣传海报设计与修改',
      coverImage: 'https://dummyimage.com/600x400/4a90e2/ffffff&text=Design',
      images: [
        'https://dummyimage.com/600x400/4a90e2/ffffff&text=Design1',
        'https://dummyimage.com/600x400/6ea8ef/ffffff&text=Design2'
      ],
      description: '<p>支持活动海报、展板、易拉宝设计。</p>',
      providerIntro: '视觉设计方向，3年实战经验',
      price: 9900,
      priceUnit: '次',
      duration: 120,
      timeTemplate: [
        { dayOfWeek: [1, 2, 3, 4, 5], slots: [{ start: '19:00', end: '21:00' }] },
        { dayOfWeek: [6, 7], slots: [{ start: '10:00', end: '12:00' }] }
      ],
      status: 'on',
      rejectReason: '',
      bookingCount: 16,
      rating: 4.8,
      reviewCount: 6,
      createTime: now,
      updateTime: now
    },
    {
      _id: 'srv_demo_002',
      merchantId: 'merchant_demo_002',
      categoryId: 'cat_007',
      name: '电脑系统维护',
      subtitle: '系统重装与常见故障处理',
      coverImage: 'https://dummyimage.com/600x400/7ab6ff/ffffff&text=Repair',
      images: [
        'https://dummyimage.com/600x400/7ab6ff/ffffff&text=Repair1',
        'https://dummyimage.com/600x400/99c7ff/ffffff&text=Repair2'
      ],
      description: '<p>支持系统重装、驱动修复、软件环境配置。</p>',
      providerIntro: '校内技术支持团队',
      price: 5900,
      priceUnit: '次',
      duration: 90,
      timeTemplate: [
        {
          dayOfWeek: [1, 2, 3, 4, 5, 6, 7],
          slots: [
            { start: '09:00', end: '11:00' },
            { start: '14:00', end: '16:00' }
          ]
        }
      ],
      status: 'on',
      rejectReason: '',
      bookingCount: 34,
      rating: 4.7,
      reviewCount: 10,
      createTime: now,
      updateTime: now
    }
  ]
}

/**
 * 按 _id 执行 upsert（存在则更新，不存在则新增）
 * @param {string} collectionName 集合名
 * @param {Array<object>} docs 文档列表
 * @returns {Promise<object>}
 */
async function upsertById(collectionName, docs) {
  let inserted = 0
  let updated = 0

  for (const doc of docs) {
    const id = doc._id
    const existsRes = await db.collection(collectionName).doc(id).get().catch(() => null)
    const exists = !!(existsRes && existsRes.data)
    if (exists) {
      await db.collection(collectionName).doc(id).set({ data: doc })
      updated += 1
    } else {
      await db.collection(collectionName).add({ data: doc })
      inserted += 1
    }
  }

  return { inserted, updated, total: docs.length }
}

/**
 * 尝试触发索引创建（云开发控制台通常需要手工建索引）
 * 这里仅通过一次查询确保集合和关键字段可用。
 */
async function warmupQueries() {
  await db.collection('merchants').where({ status: 'approved' }).limit(1).get()
  await db.collection('products').where({ status: 'on' }).limit(1).get()
  await db.collection('services').where({ status: 'on' }).limit(1).get().catch(() => null)
}

/**
 * 按文档ID删除文档（不存在则忽略）
 * @param {string} collectionName 集合名
 * @param {Array<string>} ids 文档ID列表
 * @returns {Promise<number>}
 */
async function removeByIds(collectionName, ids) {
  let removed = 0
  for (const id of ids) {
    const removeRes = await db.collection(collectionName).doc(id).remove().catch(() => null)
    if (removeRes && removeRes.stats && removeRes.stats.removed) {
      removed += Number(removeRes.stats.removed)
    }
  }
  return removed
}

/**
 * 按 where 条件扫描并删除（分页删，避免单次过大）
 * @param {string} collectionName 集合名
 * @param {object} where 查询条件
 * @returns {Promise<number>}
 */
async function removeByWhere(collectionName, where) {
  let removed = 0
  while (true) {
    const res = await db.collection(collectionName)
      .where(where)
      .field({ _id: true })
      .limit(100)
      .get()
      .catch(() => ({ data: [] }))
    const rows = Array.isArray(res.data) ? res.data : []
    if (!rows.length) break
    const ids = rows.map((r) => String(r._id || '')).filter(Boolean)
    removed += await removeByIds(collectionName, ids)
    if (rows.length < 100) break
  }
  return removed
}

/**
 * 确保集合存在：不存在时尝试自动创建
 * @param {string} collectionName 集合名
 */
async function ensureCollection(collectionName) {
  await db.collection(collectionName).limit(1).get().catch(async (error) => {
    if (!isCollectionNotExistsError(error)) throw error
    // 新版环境支持 createCollection，这里自动补建集合
    if (typeof db.createCollection === 'function') {
      await db.createCollection(collectionName)
      return
    }
    throw new Error(`集合不存在，请先在云开发控制台创建: ${collectionName}`)
  })
}

async function ensureRequiredCollections(collections) {
  for (const name of collections) {
    await ensureCollection(name)
  }
}

async function runInitProductDemo() {
  const merchants = buildMerchants()
  const products = buildProducts()

  // 先写商户，再写商品，保证 merchantId 关联完整
  const merchantResult = await upsertById('merchants', merchants)
  const productResult = await upsertById('products', products)

  await warmupQueries()

  return {
    message: '初始化完成（可重复执行）',
    collections: {
      merchants: merchantResult,
      products: productResult
    },
    tips: [
      '如需更大数据量，可在函数中扩展示例数组',
      '生产环境请删除演示数据并改为真实业务写入'
    ]
  }
}

async function runClearProductDemo() {
  const merchantIds = ['merchant_demo_001', 'merchant_demo_002']
  const productIds = ['prod_demo_001', 'prod_demo_002', 'prod_demo_003']

  const removedProducts = await removeByIds('products', productIds)
  const removedMerchants = await removeByIds('merchants', merchantIds)

  return {
    message: '演示数据清理完成',
    collections: {
      merchants: { removed: removedMerchants, targetIds: merchantIds },
      products: { removed: removedProducts, targetIds: productIds }
    }
  }
}

async function runInitServiceDemo() {
  await ensureRequiredCollections(['services'])
  const services = buildServices()
  const serviceResult = await upsertById('services', services)
  await db.collection('services').where({ status: 'on' }).limit(1).get()
  return {
    message: '服务演示数据初始化完成（可重复执行）',
    collections: {
      services: serviceResult
    }
  }
}

async function runClearServiceDemo() {
  const serviceIds = ['srv_demo_001', 'srv_demo_002']
  const removedServices = await removeByIds('services', serviceIds)
  return {
    message: '服务演示数据清理完成',
    collections: {
      services: { removed: removedServices, targetIds: serviceIds }
    }
  }
}

async function runClearDemoMerchantsDeep() {
  const merchantIds = ['merchant_demo_001', 'merchant_demo_002']
  return runClearMerchantsDeepByIds(merchantIds, '测试店铺及关联数据清理完成')
}

/**
 * 规范化传入店铺ID列表（支持 merchantIds: string[] 或 merchantId: string）
 * @param {object} event 事件入参
 * @returns {Array<string>}
 */
function normalizeMerchantIdsFromEvent(event) {
  const ids = []
  const list = Array.isArray(event?.merchantIds) ? event.merchantIds : []
  for (const raw of list) {
    const id = String(raw || '').trim()
    if (id) ids.push(id)
  }
  const single = String(event?.merchantId || '').trim()
  if (single) ids.push(single)
  return [...new Set(ids)]
}

/**
 * 深度清理指定店铺及其常见关联业务数据
 * @param {Array<string>} merchantIds 店铺ID列表
 * @param {string} message 返回文案
 */
async function runClearMerchantsDeepByIds(merchantIds, message = '店铺及关联数据清理完成') {
  const ids = [...new Set((merchantIds || []).map((x) => String(x || '').trim()).filter(Boolean))]
  if (!ids.length) {
    throw new Error('merchantIds 不能为空')
  }
  const merchantIdClause = { merchantId: db.command.in(ids) }
  const removed = {
    merchants: 0,
    products: 0,
    services: 0,
    userShopRelations: 0,
    orders: 0,
    bookings: 0,
    merchantNotices: 0
  }

  removed.products = await removeByWhere('products', merchantIdClause)
  removed.services = await removeByWhere('services', merchantIdClause)
  removed.userShopRelations = await removeByWhere('user_shop_relations', merchantIdClause).catch(() => 0)
  removed.orders = await removeByWhere('orders', merchantIdClause).catch(() => 0)
  removed.bookings = await removeByWhere('bookings', merchantIdClause).catch(() => 0)

  const noticeDocIds = ids.map((id) => `merchant_notice_${id}`)
  removed.merchantNotices = await removeByIds('system_settings', noticeDocIds).catch(() => 0)
  removed.merchants = await removeByIds('merchants', ids)

  return {
    message,
    targetMerchantIds: ids,
    removed
  }
}

async function runInitSystemConfig() {
  await ensureRequiredCollections(['system_settings'])
  const now = db.serverDate()
  const doc = {
    _id: 'contact',
    serviceHours: '周一至周日 09:00-21:00',
    supportWechat: '待管理员配置',
    supportEmail: '待管理员配置',
    updateTime: now
  }
  const existsRes = await db.collection('system_settings').doc('contact').get().catch(() => null)
  if (existsRes && existsRes.data) {
    await db.collection('system_settings').doc('contact').set({ data: omitIdField(doc) })
    return {
      message: '系统配置已更新',
      collection: 'system_settings',
      docId: 'contact',
      updated: true
    }
  }
  await db.collection('system_settings').add({ data: doc })
  return {
    message: '系统配置初始化完成',
    collection: 'system_settings',
    docId: 'contact',
    inserted: true
  }
}

async function upsertSystemSettingDoc(docId, docData) {
  const existsRes = await db.collection('system_settings').doc(docId).get().catch(() => null)
  if (existsRes && existsRes.data) {
    await db.collection('system_settings').doc(docId).set({ data: omitIdField(docData) })
    return { docId, updated: true }
  }
  await db.collection('system_settings').add({ data: docData })
  return { docId, inserted: true }
}

async function runInitHomeNoticeConfig() {
  await ensureRequiredCollections(['system_settings'])
  const now = db.serverDate()
  const doc = {
    _id: 'home_notice',
    enabled: true,
    notices: [
      {
        id: 'notice_001',
        tag: '紧急',
        text: '重要通知：本周系统将于周六 23:00-24:00 进行升级维护，请提前完成下单与预约操作。',
        priority: 120,
        publishTime: '2026-04-08 10:00:00',
        startTime: '2026-01-01 00:00:00',
        endTime: '2027-01-01 00:00:00',
        enabled: true,
        order: 1
      },
      {
        id: 'notice_002',
        tag: '活动',
        text: '活动招募：创客市集摊主征集开启。\n报名时间：4月10日-4月15日。\n报名入口：个人中心-联系客服。',
        priority: 90,
        publishTime: '2026-04-08 11:20:00',
        startTime: '2026-01-01 00:00:00',
        endTime: '2027-01-01 00:00:00',
        enabled: true,
        order: 2
      },
      {
        id: 'notice_003',
        tag: '通知',
        text: '规则更新：自提订单请在下单后48小时内完成取货，超时将自动关闭订单。',
        priority: 60,
        publishTime: '2026-04-07 18:30:00',
        startTime: '2026-01-01 00:00:00',
        endTime: '2027-01-01 00:00:00',
        enabled: true,
        order: 3
      },
      {
        id: 'notice_004',
        tag: '活动',
        text: '服务专场：本周“设计服务”与“维修服务”限时开放夜间预约时段，欢迎体验。',
        priority: 40,
        publishTime: '2026-04-06 09:15:00',
        startTime: '2026-01-01 00:00:00',
        endTime: '2027-01-01 00:00:00',
        enabled: true,
        order: 4
      },
      {
        id: 'notice_005',
        tag: '通知',
        text: '温馨提示：若遇到页面加载异常，可尝试下拉刷新，或稍后重试。',
        priority: 20,
        publishTime: '2026-04-05 14:00:00',
        startTime: '2026-01-01 00:00:00',
        endTime: '2027-01-01 00:00:00',
        enabled: true,
        order: 5
      }
    ],
    noticeText: '重要通知：本周系统将于周六 23:00-24:00 进行升级维护，请提前完成下单与预约操作。',
    updateTime: now
  }
  const result = await upsertSystemSettingDoc('home_notice', doc)
  return {
    message: '首页公告配置初始化完成',
    collection: 'system_settings',
    ...result
  }
}

/**
 * 从 merchants.ownerOpenid 生成 user_shop_relations（店主绑定，可重复执行跳过已存在）
 */
async function runMigrateUserShopRelationsFromOwners() {
  await ensureRequiredCollections(['merchants', 'user_shop_relations'])
  const mRes = await db.collection('merchants').where({ status: 'approved' }).limit(500).get()
  const rows = (mRes && mRes.data) || []
  const now = db.serverDate()
  let inserted = 0
  let skipped = 0
  for (const m of rows) {
    const oid = String(m.ownerOpenid || '').trim()
    const mid = String(m._id || '').trim()
    if (!oid || !mid) {
      skipped += 1
      continue
    }
    const exists = await db.collection('user_shop_relations').where({ _openid: oid, merchantId: mid }).limit(1).get()
    if (exists && exists.data && exists.data.length) {
      skipped += 1
      continue
    }
    await db.collection('user_shop_relations').add({
      data: {
        _openid: oid,
        merchantId: mid,
        status: 'active',
        relationRole: 'owner',
        createTime: now,
        updateTime: now
      }
    })
    inserted += 1
  }
  return {
    message: '已从 ownerOpenid 同步 user_shop_relations',
    inserted,
    skipped,
    scanned: rows.length
  }
}

async function runInitMerchantNoticeConfig(event) {
  await ensureRequiredCollections(['system_settings'])
  const merchantId = String(event?.merchantId || 'merchant_demo_001').trim()
  if (!merchantId) {
    throw new Error('merchantId 不能为空')
  }
  const now = db.serverDate()
  const docId = `merchant_notice_${merchantId}`
  const doc = {
    _id: docId,
    enabled: true,
    notices: [
      {
        id: `${merchantId}_notice_001`,
        tag: '通知',
        text: '商户公告模板：请按实际营业时间及时更新公告内容。',
        priority: 80,
        publishTime: '2026-04-08 09:00:00',
        startTime: '',
        endTime: '',
        enabled: true,
        order: 1
      },
      {
        id: `${merchantId}_notice_002`,
        tag: '活动',
        text: '商户活动模板：新品上架/限时优惠信息可在此发布。',
        priority: 60,
        publishTime: '2026-04-08 09:30:00',
        startTime: '',
        endTime: '',
        enabled: true,
        order: 2
      }
    ],
    noticeText: '商户公告模板：请按实际营业时间及时更新公告内容。',
    updateTime: now
  }
  const result = await upsertSystemSettingDoc(docId, doc)
  return {
    message: '商户公告配置初始化完成',
    collection: 'system_settings',
    merchantId,
    ...result
  }
}

exports.main = async (event) => {
  const action = String(event?.action || 'initProductDemo')

  try {
    if (action === 'checkCollections') {
      const required = ['merchants', 'products', 'services', 'bookings', 'system_settings']
      const result = []
      for (const name of required) {
        try {
          await db.collection(name).limit(1).get()
          result.push({ name, exists: true })
        } catch (error) {
          result.push({ name, exists: false, reason: String(error?.errMsg || error?.message || 'unknown') })
        }
      }
      return success({ required, result })
    }

    if (action === 'initProductDemo') {
      await ensureRequiredCollections(['merchants', 'products'])
      return success(await runInitProductDemo())
    }

    if (action === 'clearProductDemo') {
      return success(await runClearProductDemo())
    }

    if (action === 'resetProductDemo') {
      const clearResult = await runClearProductDemo()
      const initResult = await runInitProductDemo()
      return success({
        message: '演示数据重置完成',
        clearResult,
        initResult
      })
    }

    if (action === 'initServiceDemo') {
      return success(await runInitServiceDemo())
    }

    if (action === 'clearServiceDemo') {
      return success(await runClearServiceDemo())
    }

    if (action === 'clearDemoMerchantsDeep') {
      return success(await runClearDemoMerchantsDeep())
    }

    if (action === 'clearMerchantsDeepByIds') {
      const merchantIds = normalizeMerchantIdsFromEvent(event)
      return success(await runClearMerchantsDeepByIds(merchantIds))
    }

    if (action === 'initSystemConfig') {
      return success(await runInitSystemConfig())
    }

    if (action === 'initHomeNoticeConfig') {
      return success(await runInitHomeNoticeConfig())
    }

    if (action === 'initMerchantNoticeConfig') {
      return success(await runInitMerchantNoticeConfig(event))
    }

    if (action === 'migrateUserShopRelationsFromOwners') {
      return success(await runMigrateUserShopRelationsFromOwners())
    }

    if (action === 'dedupePaymentTransactionsByOutTradeNo') {
      return success(await runDedupePaymentTransactionsByOutTradeNo(event))
    }

    return fail(
      422,
      '无效的 action，仅支持 initProductDemo / clearProductDemo / resetProductDemo / initServiceDemo / clearServiceDemo / clearDemoMerchantsDeep / clearMerchantsDeepByIds / initSystemConfig / initHomeNoticeConfig / initMerchantNoticeConfig / migrateUserShopRelationsFromOwners / dedupePaymentTransactionsByOutTradeNo / checkCollections'
    )
  } catch (error) {
    console.error('[bootstrap] 执行失败', error)
    if (isCollectionNotExistsError(error)) {
      return fail(500, `初始化失败: 集合不存在，请先创建集合后重试。原始错误: ${error.message || error.errMsg || 'unknown'}`)
    }
    return fail(500, `初始化失败: ${error.message || '未知错误'}`)
  }
}
