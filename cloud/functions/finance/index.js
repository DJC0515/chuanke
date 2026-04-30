const cloud = require('wx-server-sdk')
const { canOpenidManageMerchant } = require('./merchantAccess')
const {
  ensureCollection,
  loadCollectionRows,
  backfillMerchantFinance,
  getWalletSnapshot,
  toFen,
  toIso,
  normalizeText
} = require('./financeLedger')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

async function assertAdmin(openid) {
  await ensureCollection(db, 'users')
  const uRes = await db.collection('users').where({ _openid: openid }).limit(1).get().catch(() => null)
  const u = uRes && uRes.data && uRes.data[0]
  if (!u || String(u.role || '') !== 'admin') return null
  return u
}

function normalizeMerchantId(value) {
  return String(value || '').trim().slice(0, 128)
}

function toTimeMs(raw) {
  if (!raw) return 0
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.getTime() : 0
  if (typeof raw === 'object') {
    if (Number.isFinite(raw.$date)) return Number(raw.$date)
    if (Number.isFinite(raw.seconds)) return Number(raw.seconds) * 1000
  }
  const ms = new Date(raw).getTime()
  return Number.isFinite(ms) ? ms : 0
}

function getRangeStartMs(rangeKey) {
  const now = Date.now()
  const dayMs = 24 * 60 * 60 * 1000
  const key = String(rangeKey || 'month').trim()
  if (key === 'week') return now - 7 * dayMs
  if (key === 'month') return now - 30 * dayMs
  if (key === 'quarter') return now - 90 * dayMs
  return 0
}

function maskSettlementAccount(type, accountNo) {
  const value = normalizeText(accountNo, 64)
  if (!value) return ''
  if (type === 'bank') {
    if (value.length <= 8) return value
    return `${value.slice(0, 4)}****${value.slice(-4)}`
  }
  if (value.length <= 5) return value
  return `${value.slice(0, 2)}***${value.slice(-2)}`
}

function isValidSettlementAccount(type, account) {
  const value = normalizeText(account, 64)
  if (!value) return false
  if (type === 'bank') return /^\d{10,30}$/.test(value)
  if (type === 'wechat') return /^[a-zA-Z][-_a-zA-Z0-9]{5,19}$/.test(value)
  if (type === 'alipay') return /^1\d{10}$/.test(value) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  return false
}

async function calcFinanceOverview(merchantId) {
  await backfillMerchantFinance(db, merchantId)
  const [wallet, orders, bookings, withdrawals] = await Promise.all([
    getWalletSnapshot(db, merchantId),
    loadCollectionRows(db, 'orders', { merchantId, status: 'pending_pickup' }, {
      _id: true,
      totalAmount: true
    }),
    loadCollectionRows(db, 'bookings', { merchantId, status: _.in(['pending_confirm', 'confirmed']) }, {
      _id: true,
      price: true
    }),
    loadCollectionRows(db, 'merchant_withdrawals', { merchantId }, {
      _id: true,
      status: true,
      applyAmount: true,
      arrivalAmount: true,
      paidTime: true,
      updateTime: true,
      createTime: true
    })
  ])

  let pendingSettleAmount = 0
  let frozenAmount = 0

  for (const order of orders) {
    pendingSettleAmount += toFen(order.totalAmount)
  }

  for (const booking of bookings) {
    pendingSettleAmount += toFen(booking.price)
  }

  for (const wd of withdrawals) {
    const status = String(wd.status || '')
    const amount = toFen(wd.arrivalAmount || wd.applyAmount)
    if (status === 'pending_review' || status === 'approved') frozenAmount += amount
  }

  const totalIncomeAmount = toFen(wallet && wallet.totalIncomeAmount)
  const totalExpenseAmount = toFen(wallet && wallet.totalExpenseAmount)
  const walletBalance = toFen(wallet && wallet.withdrawableBalance)
  const withdrawableBalance = Math.max(0, walletBalance - frozenAmount)

  return {
    merchantId,
    withdrawableBalance,
    pendingSettleAmount,
    frozenAmount,
    totalIncomeAmount,
    totalExpenseAmount,
    orderIncomeAmount: 0,
    bookingIncomeAmount: 0,
    refundExpenseAmount: 0,
    withdrawExpenseAmount: totalExpenseAmount,
    lastIncomeTime: String((wallet && wallet.lastLedgerTime) || '')
  }
}

async function getOverview(openid, event) {
  const merchantId = normalizeMerchantId(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该店铺财务数据')

  return success(await calcFinanceOverview(merchantId))
}

function buildWithdrawStatusLabel(status) {
  const key = String(status || '')
  if (key === 'pending_review') return '待审核'
  if (key === 'approved') return '待打款'
  if (key === 'paid') return '已打款'
  if (key === 'rejected') return '已驳回'
  if (key === 'cancelled') return '已取消'
  return key || '未知状态'
}

async function applyWithdraw(openid, event) {
  const merchantId = normalizeMerchantId(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该店铺财务数据')

  const applyAmount = toFen(event?.applyAmount)
  const accountType = normalizeText(event?.accountType, 20).toLowerCase()
  const accountName = normalizeText(event?.accountName, 40)
  const accountNo = normalizeText(event?.accountNo, 64)
  const accountHolder = normalizeText(event?.accountHolder, 40)
  const remark = normalizeText(event?.remark, 120)

  if (applyAmount <= 0) return fail(422, '提现金额必须大于 0')
  if (!['bank', 'wechat', 'alipay'].includes(accountType)) return fail(422, '提现账户类型不正确')
  if (!accountName) return fail(422, '请填写账户名称')
  if (!accountHolder) return fail(422, '请填写收款人')
  if (!isValidSettlementAccount(accountType, accountNo)) return fail(422, '收款账号格式不正确')

  await ensureCollection(db, 'merchant_withdrawals')
  const overview = await calcFinanceOverview(merchantId)
  if (applyAmount > overview.withdrawableBalance) return fail(422, '提现金额不能超过可提现余额')

  const now = new Date()
  const masked = maskSettlementAccount(accountType, accountNo)
  const payload = {
    merchantId,
    applyOpenid: openid,
    applyAmount,
    feeAmount: 0,
    arrivalAmount: applyAmount,
    accountType,
    accountName,
    accountHolder,
    accountNo,
    accountSnapshot: `${accountName} ${masked}`.trim(),
    remark,
    status: 'pending_review',
    createTime: now,
    updateTime: now
  }
  const addRes = await db.collection('merchant_withdrawals').add({ data: payload })
  return success({
    withdrawId: addRes && addRes._id ? addRes._id : '',
    status: payload.status,
    statusLabel: buildWithdrawStatusLabel(payload.status)
  })
}

async function getWithdrawList(openid, event) {
  const merchantId = normalizeMerchantId(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该店铺提现记录')

  const page = Math.max(1, Number(event.page || 1))
  const pageSize = Math.min(50, Math.max(1, Number(event.pageSize || 10)))
  const statusFilter = normalizeText(event?.statusFilter, 30)
  const where = { merchantId }
  if (statusFilter && statusFilter !== 'all') where.status = statusFilter

  await ensureCollection(db, 'merchant_withdrawals')
  const skip = (page - 1) * pageSize
  const totalRes = await db.collection('merchant_withdrawals').where(where).count().catch(() => ({ total: 0 }))
  const listRes = await db
    .collection('merchant_withdrawals')
    .where(where)
    .orderBy('createTime', 'desc')
    .skip(skip)
    .limit(pageSize)
    .get()
    .catch(() => ({ data: [] }))

  const list = ((listRes && listRes.data) || []).map((item) => ({
    withdrawId: String(item._id || ''),
    applyAmount: toFen(item.applyAmount),
    arrivalAmount: toFen(item.arrivalAmount || item.applyAmount),
    feeAmount: toFen(item.feeAmount),
    accountType: String(item.accountType || ''),
    accountName: normalizeText(item.accountName, 40),
    accountHolder: normalizeText(item.accountHolder, 40),
    accountSnapshot: normalizeText(item.accountSnapshot, 80),
    status: String(item.status || ''),
    statusLabel: buildWithdrawStatusLabel(item.status),
    rejectReason: normalizeText(item.rejectReason, 120),
    tradeNo: normalizeText(item.tradeNo, 64),
    remark: normalizeText(item.remark, 120),
    createTime: toIso(item.createTime),
    updateTime: toIso(item.updateTime),
    paidTime: toIso(item.paidTime)
  }))

  const total = Number(totalRes && totalRes.total) || 0
  return success({
    list,
    total,
    page,
    pageSize,
    hasMore: skip + list.length < total
  })
}

async function adminListWithdrawals(openid, event) {
  if (!(await assertAdmin(openid))) return fail(403, '仅管理员可操作')
  await ensureCollection(db, 'merchant_withdrawals')
  const page = Math.max(1, Number(event.page || 1))
  const pageSize = Math.min(50, Math.max(1, Number(event.pageSize || 15)))
  const statusFilter = normalizeText(event?.statusFilter, 30)
  const where = {}
  if (statusFilter && statusFilter !== 'all') where.status = statusFilter
  const skip = (page - 1) * pageSize
  const totalRes = await db.collection('merchant_withdrawals').where(where).count().catch(() => ({ total: 0 }))
  const res = await db
    .collection('merchant_withdrawals')
    .where(where)
    .orderBy('createTime', 'desc')
    .skip(skip)
    .limit(pageSize)
    .get()
    .catch(() => ({ data: [] }))
  const rows = (res && res.data) || []
  const merchantIds = Array.from(new Set(rows.map((x) => String(x.merchantId || '')).filter(Boolean)))
  const merchantMap = {}
  if (merchantIds.length) {
    const merchantRows = await loadCollectionRows(db, 'merchants', { _id: _.in(merchantIds.slice(0, 100)) }, {
      _id: true,
      name: true
    })
    for (const row of merchantRows) {
      merchantMap[String(row._id || '')] = String(row.name || '').trim()
    }
  }
  const list = rows.map((item) => ({
    withdrawId: String(item._id || ''),
    merchantId: String(item.merchantId || ''),
    merchantName: merchantMap[String(item.merchantId || '')] || '',
    applyAmount: toFen(item.applyAmount),
    arrivalAmount: toFen(item.arrivalAmount || item.applyAmount),
    feeAmount: toFen(item.feeAmount),
    accountType: String(item.accountType || ''),
    accountName: normalizeText(item.accountName, 40),
    accountHolder: normalizeText(item.accountHolder, 40),
    accountSnapshot: normalizeText(item.accountSnapshot, 80),
    status: String(item.status || ''),
    statusLabel: buildWithdrawStatusLabel(item.status),
    rejectReason: normalizeText(item.rejectReason, 120),
    tradeNo: normalizeText(item.tradeNo, 64),
    remark: normalizeText(item.remark, 120),
    createTime: toIso(item.createTime),
    updateTime: toIso(item.updateTime),
    reviewTime: toIso(item.reviewTime),
    paidTime: toIso(item.paidTime)
  }))
  const total = Number(totalRes && totalRes.total) || 0
  return success({
    list,
    total,
    page,
    pageSize,
    hasMore: skip + list.length < total
  })
}

async function writeAdminFinanceLog(adminOpenid, payload) {
  try {
    await ensureCollection(db, 'merchant_admin_logs')
    await db.collection('merchant_admin_logs').add({
      data: {
        action: String(payload.action || ''),
        adminOpenid,
        merchantId: String(payload.merchantId || ''),
        withdrawId: String(payload.withdrawId || ''),
        note: normalizeText(payload.note, 120),
        createTime: db.serverDate()
      }
    })
  } catch (error) {
    console.error('[finance] admin log failed', error)
  }
}

async function adminApproveWithdrawal(openid, event) {
  if (!(await assertAdmin(openid))) return fail(403, '仅管理员可操作')
  const withdrawId = normalizeText(event?.withdrawId, 64)
  if (!withdrawId) return fail(422, 'withdrawId 不能为空')
  await ensureCollection(db, 'merchant_withdrawals')
  const detailRes = await db.collection('merchant_withdrawals').doc(withdrawId).get().catch(() => null)
  const detail = detailRes && detailRes.data
  if (!detail) return fail(404, '提现单不存在')
  const status = String(detail.status || '')
  if (status !== 'pending_review') return fail(422, '当前状态不可审核通过')
  await db.collection('merchant_withdrawals').doc(withdrawId).update({
    data: {
      status: 'approved',
      reviewOpenid: openid,
      reviewTime: db.serverDate(),
      updateTime: db.serverDate(),
      rejectReason: ''
    }
  })
  await writeAdminFinanceLog(openid, {
    action: 'approve_withdraw',
    merchantId: detail.merchantId,
    withdrawId
  })
  return success({ ok: true, status: 'approved', statusLabel: buildWithdrawStatusLabel('approved') })
}

async function adminRejectWithdrawal(openid, event) {
  if (!(await assertAdmin(openid))) return fail(403, '仅管理员可操作')
  const withdrawId = normalizeText(event?.withdrawId, 64)
  const rejectReason = normalizeText(event?.rejectReason, 120)
  if (!withdrawId) return fail(422, 'withdrawId 不能为空')
  if (!rejectReason) return fail(422, '请填写驳回原因')
  await ensureCollection(db, 'merchant_withdrawals')
  const detailRes = await db.collection('merchant_withdrawals').doc(withdrawId).get().catch(() => null)
  const detail = detailRes && detailRes.data
  if (!detail) return fail(404, '提现单不存在')
  const status = String(detail.status || '')
  if (status !== 'pending_review' && status !== 'approved') return fail(422, '当前状态不可驳回')
  await db.collection('merchant_withdrawals').doc(withdrawId).update({
    data: {
      status: 'rejected',
      reviewOpenid: openid,
      reviewTime: db.serverDate(),
      rejectReason,
      updateTime: db.serverDate()
    }
  })
  await writeAdminFinanceLog(openid, {
    action: 'reject_withdraw',
    merchantId: detail.merchantId,
    withdrawId,
    note: rejectReason
  })
  return success({ ok: true, status: 'rejected', statusLabel: buildWithdrawStatusLabel('rejected') })
}

function buildTradeNo() {
  return `WD${Date.now()}${Math.floor(Math.random() * 9000 + 1000)}`
}

async function adminMarkWithdrawalPaid(openid, event) {
  if (!(await assertAdmin(openid))) return fail(403, '仅管理员可操作')
  const withdrawId = normalizeText(event?.withdrawId, 64)
  const tradeNo = normalizeText(event?.tradeNo, 64) || buildTradeNo()
  if (!withdrawId) return fail(422, 'withdrawId 不能为空')
  await ensureCollection(db, 'merchant_withdrawals')
  const detailRes = await db.collection('merchant_withdrawals').doc(withdrawId).get().catch(() => null)
  const detail = detailRes && detailRes.data
  if (!detail) return fail(404, '提现单不存在')
  const status = String(detail.status || '')
  if (status !== 'approved') return fail(422, '当前状态不可确认打款')

  await db.collection('merchant_withdrawals').doc(withdrawId).update({
    data: {
      status: 'paid',
      tradeNo,
      paidTime: db.serverDate(),
      updateTime: db.serverDate()
    }
  })
  await recordLedgerEntry(db, {
    merchantId: String(detail.merchantId || ''),
    bizType: 'withdraw_success',
    bizId: withdrawId,
    bizNo: tradeNo,
    amount: -toFen(detail.arrivalAmount || detail.applyAmount),
    occurTime: new Date(),
    operatorType: 'admin',
    operatorOpenid: openid,
    remark: '管理员确认已打款',
    title: '提现支出'
  })
  await writeAdminFinanceLog(openid, {
    action: 'mark_withdraw_paid',
    merchantId: detail.merchantId,
    withdrawId,
    note: tradeNo
  })
  return success({ ok: true, status: 'paid', statusLabel: buildWithdrawStatusLabel('paid'), tradeNo })
}

async function getLedgerList(openid, event) {
  const merchantId = normalizeMerchantId(event?.merchantId)
  if (!merchantId) return fail(422, 'merchantId 不能为空')
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权查看该店铺财务数据')

  await backfillMerchantFinance(db, merchantId)
  const page = Math.max(1, Number(event.page || 1))
  const pageSize = Math.min(50, Math.max(1, Number(event.pageSize || 20)))
  const rangeKey = String(event.rangeKey || 'month').trim()
  const typeFilter = String(event.typeFilter || 'all').trim()
  const startMs = getRangeStartMs(rangeKey)

  const rows = await loadCollectionRows(db, 'merchant_fund_ledger', { merchantId }, {
    _id: true,
    bizType: true,
    bizId: true,
    bizNo: true,
    amount: true,
    status: true,
    remark: true,
    title: true,
    createTime: true
  })

  let filtered = rows.map((row) => ({
    ledgerId: String(row._id || ''),
    direction: Number(row.amount || 0) >= 0 ? 'income' : 'expense',
    bizType: String(row.bizType || ''),
    bizId: String(row.bizId || ''),
    bizNo: String(row.bizNo || ''),
    title: String(row.title || (Number(row.amount || 0) >= 0 ? '收入' : '支出')),
    amount: Math.abs(toFen(row.amount)),
    occurTime: toIso(row.createTime),
    status: String(row.status || 'success'),
    remark: String(row.remark || '')
  }))
  if (startMs > 0) {
    filtered = filtered.filter((row) => toTimeMs(row.occurTime) >= startMs)
  }
  if (typeFilter === 'income') {
    filtered = filtered.filter((row) => row.direction === 'income')
  } else if (typeFilter === 'expense') {
    filtered = filtered.filter((row) => row.direction === 'expense')
  }

  filtered.sort((a, b) => toTimeMs(b.occurTime) - toTimeMs(a.occurTime))

  const total = filtered.length
  const skip = (page - 1) * pageSize
  const list = filtered.slice(skip, skip + pageSize)
  return success({
    list,
    total,
    page,
    pageSize,
    hasMore: skip + list.length < total
  })
}

exports.main = async (event) => {
  const action = String(event?.action || '')
  const wxContext = cloud.getWXContext()
  const openid = String(wxContext.OPENID || '')
  if (!openid) return fail(401, '未登录')

  try {
    if (action === 'getOverview') return await getOverview(openid, event)
    if (action === 'getLedgerList') return await getLedgerList(openid, event)
    if (action === 'applyWithdraw') return await applyWithdraw(openid, event)
    if (action === 'getWithdrawList') return await getWithdrawList(openid, event)
    if (action === 'adminListWithdrawals') return await adminListWithdrawals(openid, event)
    if (action === 'adminApproveWithdrawal') return await adminApproveWithdrawal(openid, event)
    if (action === 'adminRejectWithdrawal') return await adminRejectWithdrawal(openid, event)
    if (action === 'adminMarkWithdrawalPaid') return await adminMarkWithdrawalPaid(openid, event)
    return fail(422, '无效的 action')
  } catch (error) {
    console.error('[finance] 执行失败', error)
    return fail(500, `执行失败: ${error.message || '未知错误'}`)
  }
}
