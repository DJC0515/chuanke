/**
 * canOpenidManageMerchant 行为与 product/merchantAccess.js 对齐
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const { canOpenidManageMerchant } = require(
  path.join(__dirname, '../cloud/functions/product/merchantAccess.js')
)
const { createMockDb } = require('./mock-db')

test('空 merchantId 或 openid 为 false', async () => {
  const db = createMockDb({ merchants: { m1: { ownerOpenid: 'o1' } } })
  assert.equal(await canOpenidManageMerchant(db, '', 'm1'), false)
  assert.equal(await canOpenidManageMerchant(db, 'o1', ''), false)
})

test('商户不存在为 false', async () => {
  const db = createMockDb({ merchants: {} })
  assert.equal(await canOpenidManageMerchant(db, 'o1', 'missing'), false)
})

test('店主 ownerOpenid 命中为 true', async () => {
  const db = createMockDb({
    merchants: {
      shop1: { _id: 'shop1', ownerOpenid: 'owner_a', name: '店A' }
    }
  })
  assert.equal(await canOpenidManageMerchant(db, 'owner_a', 'shop1'), true)
})

test('非店主但关系表 active 为 true', async () => {
  const db = createMockDb({
    merchants: {
      shop1: { _id: 'shop1', ownerOpenid: 'owner_a', name: '店A' }
    },
    relations: [{ _openid: 'staff_b', merchantId: 'shop1', status: 'active' }]
  })
  assert.equal(await canOpenidManageMerchant(db, 'staff_b', 'shop1'), true)
})

test('非店主无关系但 users.role=merchant 为 true（演示兼容）', async () => {
  const db = createMockDb({
    merchants: {
      shop1: { _id: 'shop1', ownerOpenid: 'owner_a', name: '店A' }
    },
    relations: [],
    users: [{ _openid: 'demo_m', role: 'merchant' }]
  })
  assert.equal(await canOpenidManageMerchant(db, 'demo_m', 'shop1'), true)
})

test('非店主、无关系、普通用户为 false', async () => {
  const db = createMockDb({
    merchants: {
      shop1: { _id: 'shop1', ownerOpenid: 'owner_a', name: '店A' }
    },
    relations: [],
    users: [{ _openid: 'u1', role: 'user' }]
  })
  assert.equal(await canOpenidManageMerchant(db, 'u1', 'shop1'), false)
})
