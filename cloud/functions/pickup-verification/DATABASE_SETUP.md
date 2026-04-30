# 取货核销模块 - 数据库集合配置

## 需要创建的集合

### 1. verification_logs（核销日志集合）

用于记录所有核销操作，支持追溯和审计。

**集合名称：** `verification_logs`

**字段说明：**

| 字段名 | 类型 | 必填 | 说明 |
|-------|------|------|------|
| _id | String | 是 | 日志ID（自动生成） |
| orderId | String | 是 | 订单ID |
| orderNo | String | 是 | 订单号 |
| merchantId | String | 是 | 商户ID |
| pickupCode | String | 是 | 核销码 |
| operatorOpenid | String | 是 | 操作员OpenID |
| operatorName | String | 否 | 操作员姓名 |
| verificationType | String | 是 | 核销类型：online/offline |
| location | Object | 否 | 核销地点 {latitude, longitude, address} |
| traceId | String | 是 | 追踪ID |
| verifyTime | Date | 是 | 核销时间 |
| syncStatus | String | 是 | 同步状态：pending/synced |
| syncTime | Date | 否 | 同步时间 |
| metadata | Object | 否 | 元数据 |

**索引建议：**

1. `merchantId + verifyTime`（降序）- 用于查询商户核销日志
2. `orderId` - 用于查询订单核销记录
3. `traceId` - 用于日志追踪

**权限设置：**

```json
{
  "read": true,
  "write": false
}
```

说明：仅云函数可写，所有用户可读（用于审计）

---

## orders 集合需要新增的字段

### 新增字段列表

| 字段名 | 类型 | 说明 |
|-------|------|------|
| pickupOperatorOpenid | String | 核销操作员OpenID |
| pickupLocation | Object | 核销地点 {latitude, longitude, address} |
| isOfflineSync | Boolean | 是否离线核销同步 |
| verificationLogs | Array | 核销操作日志数组 |

### verificationLogs 数组元素结构

```javascript
{
  action: String,        // 操作类型：verify_pickup/offline_sync
  operator: String,      // 操作员OpenID
  detail: String,        // 操作详情
  metadata: Object,      // 元数据
  timestamp: Date        // 操作时间
}
```

---

## 创建步骤

### 方法一：通过云开发控制台（推荐）

1. 打开微信开发者工具
2. 点击顶部 **"云开发"** 按钮
3. 选择 **"数据库"**
4. 点击 **"添加集合"**
5. 输入集合名称：`verification_logs`
6. 点击 **"确定"**

### 方法二：通过代码创建

创建初始化脚本：

```javascript
// scripts/init-verification-logs.js
const cloud = require('wx-server-sdk')

cloud.init({
  env: 'your-env-id' // 替换为你的云环境ID
})

const db = cloud.database()

async function init() {
  try {
    // 注意：微信云开发不支持通过API创建集合
    // 需要手动在控制台创建
    console.log('请手动在云开发控制台创建 verification_logs 集合')
    console.log('集合创建后，请配置权限和索引')
  } catch (e) {
    console.error('初始化失败', e)
  }
}

init()
```

---

## 配置索引

创建集合后，需要在云开发控制台配置索引：

1. 进入 `verification_logs` 集合
2. 点击 **"索引管理"**
3. 添加以下索引：

**索引1：merchantId + verifyTime**
- 字段：`merchantId`（升序）+ `verifyTime`（降序）
- 类型：复合索引

**索引2：orderId**
- 字段：`orderId`（升序）
- 类型：单字段索引

**索引3：traceId**
- 字段：`traceId`（升序）
- 类型：单字段索引

---

## 配置权限

1. 进入 `verification_logs` 集合
2. 点击 **"权限设置"**
3. 选择 **"自定义权限"**
4. 配置权限JSON：

```json
{
  "read": true,
  "write": "doc._openid == auth.openid"
}
```

或者更严格的权限：

```json
{
  "read": true,
  "write": false
}
```

说明：所有用户可读，仅云函数可写

---

## 验证配置

创建集合后，可以通过云函数测试是否配置正确：

```javascript
// 测试写入
const result = await db.collection('verification_logs').add({
  data: {
    orderId: 'test_order',
    orderNo: 'TEST001',
    merchantId: 'test_merchant',
    pickupCode: '123456',
    operatorOpenid: 'test_openid',
    verificationType: 'online',
    traceId: 'test_trace',
    verifyTime: new Date(),
    syncStatus: 'synced'
  }
})

console.log('写入成功', result)

// 测试读取
const logs = await db.collection('verification_logs')
  .where({ merchantId: 'test_merchant' })
  .get()

console.log('读取成功', logs.data.length)
```

---

## 注意事项

1. **集合名称**：必须为 `verification_logs`，与云函数中的代码一致
2. **权限配置**：确保云函数有写入权限
3. **索引配置**：合理配置索引可提高查询性能
4. **数据备份**：建议定期备份核销日志数据
5. **数据清理**：可定期清理90天前的日志（根据业务需求）

---

## 数据清理策略（可选）

创建定时任务清理旧日志：

```javascript
// cloud/functions/cleanup-verification-logs/index.js
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

exports.main = async (event, context) => {
  const ninetyDaysAgo = new Date()
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90)

  const result = await db.collection('verification_logs')
    .where({
      verifyTime: db.command.lt(ninetyDaysAgo)
    })
    .remove()

  return {
    code: 0,
    message: '清理完成',
    deletedCount: result.stats.removed
  }
}
```

配置定时触发器：
- 触发周期：每天凌晨2点
- Cron表达式：`0 2 * * *`
