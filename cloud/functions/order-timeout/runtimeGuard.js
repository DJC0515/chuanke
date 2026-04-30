/**
 * 任务运行守卫（无 Redis 回退版）
 *
 * 说明：
 * 1) 通过云数据库实现简化分布式锁与幂等记录；
 * 2) 该实现偏“尽力而为”，后续可平滑替换为 Redis；
 * 3) 不应影响主流程可用性：守卫异常时，调用方可选择降级继续执行。
 */

function nowMs() {
  return Date.now()
}

function toDate(raw) {
  if (!raw) return null
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

function buildOwnerTag(prefix) {
  return `${String(prefix || 'owner')}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

async function ensureGuardCollection(db) {
  await db.collection('job_runtime_guard').limit(1).get().catch(async (error) => {
    const msg = String(error && (error.errMsg || error.message) ? (error.errMsg || error.message) : '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection('job_runtime_guard')
      return
    }
    throw new Error('job_runtime_guard 集合不存在，请先创建')
  })
}

async function acquireTaskLock(db, key, owner, ttlSeconds) {
  const lockKey = String(key || '').trim()
  const ownerTag = String(owner || '').trim()
  if (!lockKey || !ownerTag) return { ok: false, reason: 'invalid_args' }
  const ttlMs = Math.max(5, Number(ttlSeconds || 60)) * 1000
  const now = nowMs()
  const expireAt = new Date(now + ttlMs)

  const query = await db.collection('job_runtime_guard').where({
    type: 'lock',
    key: lockKey
  }).limit(1).get().catch(() => ({ data: [] }))
  const row = query && query.data && query.data[0]

  if (!row || !row._id) {
    await db.collection('job_runtime_guard').add({
      data: {
        type: 'lock',
        key: lockKey,
        owner: ownerTag,
        expireAt,
        updateTime: new Date(),
        createTime: new Date()
      }
    })
    return { ok: true, owner: ownerTag, expireAt }
  }

  const rowExpire = toDate(row.expireAt)
  const expired = !rowExpire || rowExpire.getTime() <= now
  if (expired || String(row.owner || '') === ownerTag) {
    await db.collection('job_runtime_guard').doc(row._id).update({
      data: {
        owner: ownerTag,
        expireAt,
        updateTime: new Date()
      }
    })
    return { ok: true, owner: ownerTag, expireAt }
  }
  return { ok: false, reason: 'locked', owner: String(row.owner || ''), expireAt: row.expireAt || null }
}

async function releaseTaskLock(db, key, owner) {
  const lockKey = String(key || '').trim()
  const ownerTag = String(owner || '').trim()
  if (!lockKey || !ownerTag) return false
  const query = await db.collection('job_runtime_guard').where({
    type: 'lock',
    key: lockKey
  }).limit(1).get().catch(() => ({ data: [] }))
  const row = query && query.data && query.data[0]
  if (!row || !row._id) return false
  if (String(row.owner || '') !== ownerTag) return false
  await db.collection('job_runtime_guard').doc(row._id).update({
    data: {
      expireAt: new Date(0),
      updateTime: new Date()
    }
  }).catch(() => null)
  return true
}

async function getIdempotentState(db, key) {
  const idemKey = String(key || '').trim()
  if (!idemKey) return null
  const query = await db.collection('job_runtime_guard').where({
    type: 'idempotent',
    key: idemKey
  }).limit(1).get().catch(() => ({ data: [] }))
  const row = query && query.data && query.data[0]
  if (!row) return null
  const expireAt = toDate(row.expireAt)
  if (!expireAt || expireAt.getTime() <= nowMs()) return null
  return row
}

async function markIdempotentSuccess(db, key, ttlSeconds, payload) {
  const idemKey = String(key || '').trim()
  if (!idemKey) return false
  const ttlMs = Math.max(30, Number(ttlSeconds || 24 * 60 * 60)) * 1000
  const expireAt = new Date(nowMs() + ttlMs)
  const query = await db.collection('job_runtime_guard').where({
    type: 'idempotent',
    key: idemKey
  }).limit(1).get().catch(() => ({ data: [] }))
  const row = query && query.data && query.data[0]
  const data = {
    type: 'idempotent',
    key: idemKey,
    status: 'success',
    payload: payload || null,
    expireAt,
    updateTime: new Date()
  }
  if (row && row._id) {
    await db.collection('job_runtime_guard').doc(row._id).update({ data })
    return true
  }
  await db.collection('job_runtime_guard').add({
    data: {
      ...data,
      createTime: new Date()
    }
  })
  return true
}

module.exports = {
  buildOwnerTag,
  ensureGuardCollection,
  acquireTaskLock,
  releaseTaskLock,
  getIdempotentState,
  markIdempotentSuccess
}
