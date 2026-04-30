/**
 * 商户钱包/流水单源文件。
 *
 * 用途：
 * 1. 订单完成、预约完成时自动入账。
 * 2. 财务中心优先读取钱包快照与资金流水。
 * 3. 支持按商户做一次历史补账，避免旧数据丢失。
 *
 * 修改后请运行：
 * `node scripts/sync-finance-ledger.js`
 */
async function ensureCollection(db, name) {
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

function normalizeText(value, maxLen) {
  const text = String(value || '').trim()
  return maxLen ? text.slice(0, maxLen) : text
}

function toFen(value) {
  const n = Math.floor(Number(value || 0))
  if (!Number.isFinite(n)) return 0
  return n
}

function toIso(raw) {
  if (!raw) return ''
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.toISOString() : ''
  if (typeof raw === 'object') {
    if (Number.isFinite(raw.$date)) {
      const d = new Date(Number(raw.$date))
      return Number.isFinite(d.getTime()) ? d.toISOString() : ''
    }
    if (Number.isFinite(raw.seconds)) {
      const d = new Date(Number(raw.seconds) * 1000)
      return Number.isFinite(d.getTime()) ? d.toISOString() : ''
    }
  }
  const d = new Date(raw)
  return Number.isFinite(d.getTime()) ? d.toISOString() : ''
}

async function loadCollectionRows(db, collection, where, field) {
  const maxRows = 1000
  const pageSize = 200
  let skip = 0
  const out = []
  while (skip < maxRows) {
    const query = db.collection(collection).where(where).skip(skip).limit(pageSize)
    const res = await (field ? query.field(field).get() : query.get()).catch((err) => {
      const msg = String(err?.message || err?.errMsg || '')
      const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
      if (notExist) return { data: [] }
      throw err
    })
    const rows = (res && res.data) || []
    out.push(...rows)
    if (rows.length < pageSize) break
    skip += pageSize
  }
  return out
}

async function ensureFinanceCollections(db) {
  await ensureCollection(db, 'merchant_wallets')
  await ensureCollection(db, 'merchant_fund_ledger')
}

async function recordLedgerEntry(db, payload) {
  await ensureFinanceCollections(db)
  const merchantId = normalizeText(payload?.merchantId, 128)
  const bizType = normalizeText(payload?.bizType, 40)
  const bizId = normalizeText(payload?.bizId, 64)
  if (!merchantId || !bizType || !bizId) {
    throw new Error('recordLedgerEntry 缺少 merchantId / bizType / bizId')
  }

  return db.runTransaction(async (transaction) => {
    const existRes = await transaction
      .collection('merchant_fund_ledger')
      .where({ merchantId, bizType, bizId })
      .limit(1)
      .get()
      .catch(() => ({ data: [] }))
    const existing = existRes && existRes.data && existRes.data[0]
    if (existing) {
      return { duplicated: true, ledgerId: String(existing._id || ''), walletChanged: false }
    }

    const walletRes = await transaction
      .collection('merchant_wallets')
      .where({ merchantId })
      .limit(1)
      .get()
      .catch(() => ({ data: [] }))
    const wallet = walletRes && walletRes.data && walletRes.data[0]
    const amount = toFen(payload?.amount)
    const balanceBefore = toFen(wallet && wallet.withdrawableBalance)
    const balanceAfter = balanceBefore + amount
    const now = new Date()
    const ledgerData = {
      merchantId,
      bizType,
      bizId,
      bizNo: normalizeText(payload?.bizNo, 64),
      amount,
      balanceBefore,
      balanceAfter,
      status: normalizeText(payload?.status, 20) || 'success',
      operatorType: normalizeText(payload?.operatorType, 20) || 'system',
      operatorOpenid: normalizeText(payload?.operatorOpenid, 80),
      remark: normalizeText(payload?.remark, 120),
      title: normalizeText(payload?.title, 40),
      createTime: payload?.occurTime || now,
      updateTime: now
    }
    const ledgerRes = await transaction.collection('merchant_fund_ledger').add({ data: ledgerData })

    const walletPatch = {
      withdrawableBalance: balanceAfter,
      totalIncomeAmount: toFen(wallet && wallet.totalIncomeAmount) + (amount > 0 ? amount : 0),
      totalExpenseAmount: toFen(wallet && wallet.totalExpenseAmount) + (amount < 0 ? Math.abs(amount) : 0),
      lastLedgerTime: payload?.occurTime || now,
      updateTime: now
    }

    if (wallet && wallet._id) {
      await transaction.collection('merchant_wallets').doc(wallet._id).update({ data: walletPatch })
    } else {
      await transaction.collection('merchant_wallets').add({
        data: {
          merchantId,
          withdrawableBalance: balanceAfter,
          totalIncomeAmount: amount > 0 ? amount : 0,
          totalExpenseAmount: amount < 0 ? Math.abs(amount) : 0,
          lastLedgerTime: payload?.occurTime || now,
          createTime: now,
          updateTime: now
        }
      })
    }

    return {
      duplicated: false,
      ledgerId: ledgerRes && ledgerRes._id ? ledgerRes._id : '',
      walletChanged: true
    }
  })
}

async function backfillMerchantFinance(db, merchantId) {
  const mid = normalizeText(merchantId, 128)
  if (!mid) return
  await ensureFinanceCollections(db)

  const [orders, bookings, withdrawals] = await Promise.all([
    loadCollectionRows(db, 'orders', { merchantId: mid, status: 'completed' }, {
      _id: true,
      orderNo: true,
      totalAmount: true,
      pickupTime: true,
      updateTime: true,
      createTime: true
    }),
    loadCollectionRows(db, 'bookings', { merchantId: mid, status: 'completed' }, {
      _id: true,
      bookingNo: true,
      price: true,
      completeTime: true,
      updateTime: true,
      createTime: true
    }),
    loadCollectionRows(db, 'merchant_withdrawals', { merchantId: mid, status: 'paid' }, {
      _id: true,
      tradeNo: true,
      arrivalAmount: true,
      applyAmount: true,
      paidTime: true,
      updateTime: true,
      createTime: true
    })
  ])

  for (const order of orders) {
    await recordLedgerEntry(db, {
      merchantId: mid,
      bizType: 'order_income',
      bizId: String(order._id || ''),
      bizNo: String(order.orderNo || ''),
      amount: toFen(order.totalAmount),
      occurTime: order.pickupTime || order.updateTime || order.createTime || new Date(),
      operatorType: 'system',
      remark: `订单号 ${String(order.orderNo || '').trim() || '-'}`,
      title: '订单收入'
    })
  }

  for (const booking of bookings) {
    await recordLedgerEntry(db, {
      merchantId: mid,
      bizType: 'booking_income',
      bizId: String(booking._id || ''),
      bizNo: String(booking.bookingNo || ''),
      amount: toFen(booking.price),
      occurTime: booking.completeTime || booking.updateTime || booking.createTime || new Date(),
      operatorType: 'system',
      remark: `预约号 ${String(booking.bookingNo || '').trim() || '-'}`,
      title: '预约收入'
    })
  }

  for (const wd of withdrawals) {
    await recordLedgerEntry(db, {
      merchantId: mid,
      bizType: 'withdraw_success',
      bizId: String(wd._id || ''),
      bizNo: String(wd.tradeNo || ''),
      amount: -toFen(wd.arrivalAmount || wd.applyAmount),
      occurTime: wd.paidTime || wd.updateTime || wd.createTime || new Date(),
      operatorType: 'system',
      remark: '提现打款成功',
      title: '提现支出'
    })
  }
}

async function getWalletSnapshot(db, merchantId) {
  const mid = normalizeText(merchantId, 128)
  if (!mid) return null
  await ensureFinanceCollections(db)
  const walletRes = await db.collection('merchant_wallets').where({ merchantId: mid }).limit(1).get().catch(() => ({ data: [] }))
  const wallet = walletRes && walletRes.data && walletRes.data[0]
  if (!wallet) return null
  return {
    merchantId: mid,
    withdrawableBalance: toFen(wallet.withdrawableBalance),
    totalIncomeAmount: toFen(wallet.totalIncomeAmount),
    totalExpenseAmount: toFen(wallet.totalExpenseAmount),
    lastLedgerTime: toIso(wallet.lastLedgerTime),
    createTime: toIso(wallet.createTime),
    updateTime: toIso(wallet.updateTime)
  }
}

async function reverseLedgerEntry(db, payload) {
  await ensureFinanceCollections(db)
  const merchantId = normalizeText(payload?.merchantId, 128)
  const sourceBizType = normalizeText(payload?.sourceBizType, 40)
  const sourceBizId = normalizeText(payload?.sourceBizId, 64)
  const reverseBizType = normalizeText(payload?.reverseBizType, 40)
  const reverseBizId = normalizeText(payload?.reverseBizId, 64)
  if (!merchantId || !sourceBizType || !sourceBizId || !reverseBizType || !reverseBizId) {
    throw new Error('reverseLedgerEntry 缺少必要参数')
  }

  const sourceRes = await db
    .collection('merchant_fund_ledger')
    .where({ merchantId, bizType: sourceBizType, bizId: sourceBizId })
    .limit(1)
    .get()
    .catch(() => ({ data: [] }))
  const source = sourceRes && sourceRes.data && sourceRes.data[0]
  if (!source) {
    return { skipped: true, reason: 'source_not_found' }
  }

  return recordLedgerEntry(db, {
    merchantId,
    bizType: reverseBizType,
    bizId: reverseBizId,
    bizNo: normalizeText(payload?.bizNo, 64) || normalizeText(source.bizNo, 64),
    amount: -Math.abs(toFen(source.amount)),
    occurTime: payload?.occurTime || new Date(),
    status: 'success',
    operatorType: normalizeText(payload?.operatorType, 20) || 'system',
    operatorOpenid: normalizeText(payload?.operatorOpenid, 80),
    remark: normalizeText(payload?.remark, 120),
    title: normalizeText(payload?.title, 40)
  })
}

module.exports = {
  ensureCollection,
  ensureFinanceCollections,
  loadCollectionRows,
  recordLedgerEntry,
  backfillMerchantFinance,
  getWalletSnapshot,
  reverseLedgerEntry,
  toFen,
  toIso,
  normalizeText
}
