# 取货核销模块 - 部署指南

## 一、部署云函数

### 1. 上传 pickup-verification 云函数

1. 打开微信开发者工具
2. 在左侧文件树找到 `cloud/functions/pickup-verification` 文件夹
3. **右键点击** `pickup-verification` 文件夹
4. 选择 **"上传并部署：云端安装依赖"**
5. 等待上传完成（显示"上传成功"）

### 2. 验证部署

1. 在云开发控制台中点击 **"云函数"**
2. 查看 `pickup-verification` 是否在列表中
3. 状态应显示为"部署成功"

### 3. 测试云函数

在云函数列表中点击 `pickup-verification`，切换到 **"测试"** 标签：

**测试1：验证取货码**

```json
{
  "action": "validatePickupCode",
  "pickupCode": "123456",
  "merchantId": "your_merchant_id"
}
```

**测试2：查询待核销订单**

```json
{
  "action": "getPendingPickupOrders",
  "merchantId": "your_merchant_id",
  "page": 1,
  "pageSize": 10
}
```

---

## 二、创建数据库集合

### 1. 创建 verification_logs 集合

1. 点击顶部 **"云开发"** 按钮
2. 选择 **"数据库"**
3. 点击 **"添加集合"**
4. 输入集合名称：`verification_logs`
5. 点击 **"确定"**

### 2. 配置索引

进入 `verification_logs` 集合 → **索引管理** → 添加：

1. **merchantId + verifyTime**（复合索引）
   - merchantId：升序
   - verifyTime：降序

2. **orderId**（单字段索引）
   - orderId：升序

3. **traceId**（单字段索引）
   - traceId：升序

### 3. 配置权限

进入 `verification_logs` 集合 → **权限设置** → **自定义权限**：

```json
{
  "read": true,
  "write": false
}
```

---

## 三、更新 orders 集合（可选）

如果 orders 集合已存在，无需创建，但需要确保支持以下字段：

- `pickupOperatorOpenid`（String）
- `pickupLocation`（Object）
- `isOfflineSync`（Boolean）
- `verificationLogs`（Array）

这些字段会在首次核销时自动创建。

---

## 四、更新 order 云函数

order 云函数已自动集成新的核销模块，需要重新上传：

1. 右键点击 `cloud/functions/order` 文件夹
2. 选择 **"上传并部署：云端安装依赖"**
3. 等待上传完成

---

## 五、小程序端配置

### 1. 页面已自动注册

`pages/merchant/pickup-verify/pickup-verify` 已在 app.json 中注册

### 2. 添加入口按钮

在商户订单列表或订单详情页添加核销入口：

**示例：在订单列表中添加核销按钮**

```javascript
// miniprogram/pages/merchant/order/order.js
onVerifyTap(e) {
  const orderId = e.currentTarget.dataset.id
  const pickupCode = e.currentTarget.dataset.code
  const merchantId = this.data.merchantId
  
  wx.navigateTo({
    url: `/pages/merchant/pickup-verify/pickup-verify?orderId=${orderId}&pickupCode=${pickupCode}&merchantId=${merchantId}`
  })
}
```

**WXML：**

```html
<van-button 
  wx:if="{{ item.status === 'pending_pickup' }}"
  type="primary" 
  size="small"
  bind:click="onVerifyTap"
  data-id="{{ item.orderId }}"
  data-code="{{ item.pickupCode }}"
>
  核销
</van-button>
```

---

## 六、功能测试

### 测试1：扫码核销

1. 以商户身份登录小程序
2. 进入 **"取货核销"** 页面
3. 选择 **"扫码核销"** 模式
4. 点击 **"扫描二维码"**
5. 扫描订单的核销码
6. 验证订单信息
7. 点击 **"确认核销"**
8. 验证核销成功

### 测试2：手动输入核销

1. 选择 **"手动输入"** 模式
2. 输入6位取货码
3. 输入商户ID
4. 点击 **"验证取货码"**
5. 确认订单信息
6. 点击 **"确认核销"**

### 测试3：离线核销

1. 关闭网络（飞行模式）
2. 执行核销操作
3. 系统提示网络错误
4. 记录保存到本地存储
5. 恢复网络
6. 自动同步离线记录

### 测试4：防重复核销

1. 核销一个订单
2. 再次尝试核销同一订单
3. 应提示"订单已被核销，请勿重复操作"

### 测试5：过期核销码

1. 等待核销码过期（24小时）
2. 尝试核销
3. 应提示"核销码已过期，请联系客服重置"

---

## 七、安全验证

### 1. 权限验证

- ✅ 仅商户可核销订单
- ✅ 只能核销本商户的订单
- ✅ 操作员需有商户管理权限

### 2. 核销码验证

- ✅ 核销码格式验证（6位数字）
- ✅ 核销码与订单绑定
- ✅ 核销码24小时有效期
- ✅ 防重复核销

### 3. 操作追溯

- ✅ 每次核销生成唯一 traceId
- ✅ 记录操作员、时间、地点
- ✅ 核销日志独立存储

---

## 八、监控和日志

### 1. 查看核销日志

```javascript
// 查询某商户的核销日志
const res = await call('pickup-verification', {
  action: 'getVerificationLogs',
  merchantId: 'merchant_001',
  page: 1,
  pageSize: 20
})
```

### 2. 查看云函数日志

在云开发控制台 → 云函数 → pickup-verification → 日志

搜索关键词：
- `[PICKUP]` - 所有核销相关日志
- `核销成功` - 成功核销记录
- `核销失败` - 失败核销记录

### 3. 告警监控

建议监控以下指标：
- 核销失败率 > 5%
- 核销码过期数量
- 离线核销同步失败数量

---

## 九、常见问题

### Q1: 核销时提示"无权核销该订单"

**原因：** 当前用户没有该商户的管理权限

**解决：** 
1. 确认已登录正确的商户账号
2. 检查 merchantAccess 配置
3. 联系管理员添加权限

### Q2: 核销码验证失败

**原因：** 核销码已过期或已被使用

**解决：**
1. 检查核销码有效期（24小时）
2. 查看订单是否已被核销
3. 如需重置，调用 resetPickupCode 接口

### Q3: 离线核销同步失败

**原因：** 离线时间过长，核销码已过期

**解决：**
1. 离线核销应在24小时内同步
2. 检查网络连接
3. 手动重试同步

### Q4: 位置信息获取失败

**原因：** 未授权位置权限

**解决：**
1. 在小程序设置中开启位置权限
2. 或在 manifest.json 中配置位置权限

---

## 十、性能优化建议

### 1. 数据库优化

- 合理配置索引（见 DATABASE_SETUP.md）
- 定期清理旧日志（90天前）
- 使用分页查询，避免一次性加载大量数据

### 2. 缓存策略

- 待核销订单列表可缓存5分钟
- 核销成功后立即清除相关缓存

### 3. 网络优化

- 核销操作使用 loading 提示
- 超时时间设置为10秒
- 失败后提供重试机制

---

## 十一、后续优化方向

### 1. 批量核销

支持一次核销多个订单（适用于批发场景）

### 2. 人脸识别核销

结合人脸识别技术，提高核销安全性

### 3. 智能核销

根据用户位置和订单信息，智能推荐核销订单

### 4. 数据统计

提供核销数据统计分析功能：
- 每日核销数量
- 核销时长分布
- 高峰时段分析

---

## 附录：文件清单

### 云函数文件

```
cloud/functions/pickup-verification/
├── index.js           # 核心代码
├── package.json       # 依赖配置
├── README.md          # API文档
── DATABASE_SETUP.md  # 数据库配置
```

### 小程序页面文件

```
miniprogram/pages/merchant/pickup-verify/
── pickup-verify.js    # 页面逻辑
├── pickup-verify.wxml  # 页面结构
├── pickup-verify.wxss  # 页面样式
└── pickup-verify.json  # 页面配置
```

### 已更新的文件

```
cloud/functions/order/
└── index.js           # 集成了新的核销模块

miniprogram/
└── app.json           # 注册了核销页面
```
