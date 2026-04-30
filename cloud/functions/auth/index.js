const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

/** 将数组按固定长度分块（用于 _.in 批量查询，避免 N+1 doc 请求） */
function chunkArray(arr, size) {
  const out = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

/**
 * 与 merchant 云函数一致：汇总可管理店铺（店主 + 关系表）
 */
async function ensureUserShopRelationsCollection() {
  await db.collection('user_shop_relations').limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection('user_shop_relations')
      return
    }
    throw new Error('user_shop_relations 集合不存在，请先在云开发控制台创建')
  })
}

async function listAccessibleShops(openid) {
  await ensureUserShopRelationsCollection()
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

function computeEffectiveRole(user, shops) {
  if (String(user.role || '') === 'admin') return 'admin'
  if (shops.length > 0) return 'merchant'
  if (String(user.role || '') === 'merchant') return 'merchant'
  return 'user'
}

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

function normalizeProfile(profile = {}) {
  return {
    nickName: String(profile.nickName || '').trim(),
    avatarUrl: String(profile.avatarUrl || '').trim(),
    gender: Number(profile.gender || 0),
    country: String(profile.country || ''),
    province: String(profile.province || ''),
    city: String(profile.city || ''),
    language: String(profile.language || '')
  }
}

async function ensureUsersCollection() {
  await db.collection('users').limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error
    if (typeof db.createCollection === 'function') {
      await db.createCollection('users')
      return
    }
    throw new Error('users 集合不存在，请先在云开发控制台创建')
  })
}

async function getOrCreateUser(openid) {
  const now = db.serverDate()
  const queryRes = await db.collection('users').where({ _openid: openid }).limit(1).get()
  const user = queryRes.data && queryRes.data[0]
  if (user) {
    await db.collection('users').doc(user._id).update({
      data: {
        lastLoginTime: now,
        updateTime: now
      }
    })
    return { ...user, _id: user._id }
  }

  const baseDoc = {
    _openid: openid,
    role: 'user',
    profileAuthorized: false,
    nickName: '',
    avatarUrl: '',
    gender: 0,
    country: '',
    province: '',
    city: '',
    language: '',
    lastLoginTime: now,
    createTime: now,
    updateTime: now
  }
  const addRes = await db.collection('users').add({ data: baseDoc })
  return { ...baseDoc, _id: addRes._id }
}

async function getMerchantIdByOwner(openid) {
  const res = await db.collection('merchants')
    .where({ ownerOpenid: openid, status: 'approved' })
    .limit(1)
    .get()
    .catch(() => null)
  const merchant = res && res.data && res.data[0] ? res.data[0] : null
  return merchant ? String(merchant._id || '') : ''
}

async function resolveLoginMerchantId(openid, user, shops) {
  if (shops.length > 0) return String(shops[0].merchantId || '')
  const byOwner = await getMerchantIdByOwner(openid)
  if (byOwner) return byOwner
  if (String(user.role || '') === 'merchant') return ''
  return ''
}

/** 有关系表或店主能力时，将 users.role 同步为 merchant（便于前端展示） */
async function syncMerchantRoleIfNeeded(user, shops) {
  const effective = computeEffectiveRole(user, shops)
  if (effective !== 'merchant') return user
  if (String(user.role || '') === 'merchant') return user
  const now = db.serverDate()
  await db.collection('users').doc(user._id).update({
    data: { role: 'merchant', updateTime: now }
  })
  return { ...user, role: 'merchant' }
}

exports.main = async (event) => {
  try {
    const action = String(event?.action || 'login')
    const wxContext = cloud.getWXContext()
    const openid = String(wxContext.OPENID || '')
    if (!openid) return fail(401, '未登录')

    await ensureUsersCollection()

    if (action === 'login') {
      let user = await getOrCreateUser(openid)
      const shops = await listAccessibleShops(openid)
      user = await syncMerchantRoleIfNeeded(user, shops)
      const merchantId = await resolveLoginMerchantId(openid, user, shops)
      const effectiveRole = computeEffectiveRole(user, shops)
      return success({
        openid,
        merchantId,
        shops,
        profileAuthorized: Boolean(user.profileAuthorized),
        profile: {
          nickName: String(user.nickName || ''),
          avatarUrl: String(user.avatarUrl || ''),
          gender: Number(user.gender || 0),
          country: String(user.country || ''),
          province: String(user.province || ''),
          city: String(user.city || ''),
          language: String(user.language || ''),
          role: effectiveRole
        }
      })
    }

    if (action === 'getProfile') {
      let user = await getOrCreateUser(openid)
      const shops = await listAccessibleShops(openid)
      user = await syncMerchantRoleIfNeeded(user, shops)
      const merchantId = await resolveLoginMerchantId(openid, user, shops)
      const effectiveRole = computeEffectiveRole(user, shops)
      return success({
        openid,
        merchantId,
        shops,
        profileAuthorized: Boolean(user.profileAuthorized),
        profile: {
          nickName: String(user.nickName || ''),
          avatarUrl: String(user.avatarUrl || ''),
          gender: Number(user.gender || 0),
          country: String(user.country || ''),
          province: String(user.province || ''),
          city: String(user.city || ''),
          language: String(user.language || ''),
          role: effectiveRole
        }
      })
    }

    if (action === 'updateProfile') {
      const profile = normalizeProfile(event.profile || {})
      const queryRes = await db.collection('users').where({ _openid: openid }).limit(1).get()
      const user = queryRes.data && queryRes.data[0]
      const now = db.serverDate()
      if (user) {
        await db.collection('users').doc(user._id).update({
          data: {
            ...profile,
            profileAuthorized: true,
            updateTime: now
          }
        })
      } else {
        await db.collection('users').add({
          data: {
            _openid: openid,
            role: 'user',
            profileAuthorized: true,
            ...profile,
            createTime: now,
            updateTime: now,
            lastLoginTime: now
          }
        })
      }
      const queryAfter = await db.collection('users').where({ _openid: openid }).limit(1).get()
      let u = (queryAfter.data && queryAfter.data[0]) || user
      const shops = await listAccessibleShops(openid)
      u = u ? await syncMerchantRoleIfNeeded(u, shops) : u
      const merchantId = u ? await resolveLoginMerchantId(openid, u, shops) : ''
      const effectiveRole = u ? computeEffectiveRole(u, shops) : 'user'
      return success({
        openid,
        merchantId,
        shops,
        profileAuthorized: true,
        profile: {
          ...profile,
          role: effectiveRole
        }
      })
    }

    if (action === 'logout') {
      const queryRes = await db.collection('users').where({ _openid: openid }).limit(1).get()
      const user = queryRes.data && queryRes.data[0]
      if (user) {
        await db.collection('users').doc(user._id).update({
          data: {
            profileAuthorized: false,
            updateTime: db.serverDate()
          }
        })
      }
      return success({ openid, profileAuthorized: false })
    }

    return fail(422, '无效的 action')
  } catch (error) {
    console.error('[auth] 执行失败', error)
    return fail(500, `执行失败: ${error.message || '未知错误'}`)
  }
}
