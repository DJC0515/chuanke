# 若依后台管理模块

> 文档状态：规划参考（P2）。  
> 说明：当前仓库主业务闭环以小程序端 + 云函数为核心，本文件用于后台扩展设计，不作为小程序现网流程判定依据。

> ⚠️ 实现对齐说明（2026-04-26）：当前仓库 **不存在**名为 `admin` 的云函数；管理员能力主要通过小程序管理员端页面 + 云函数 `system/merchant/finance/review` 等实现。本文中的 `admin/getOverview` 等接口为历史规划示例，如需落地请以现有云函数 action 重新设计对接层。

> **基础框架**：RuoYi-Vue（前后端分离版）  
> **数据源**：通过 HTTP 调用云开发 API（不直连云数据库）  
> **开发模式**：在若依现有菜单/角色/权限体系上新增业务模块

---

## 一、整体菜单结构

```
环院创客帮管理系统
├── 🏠 首页（数据看板）
│   └── 数据概览
│
├── 📊 数据中心
│   ├── 数据概览
│   └── 交易记录（支付流水对账）
│
├── 🏪 商户管理
│   ├── 商户入驻审核
│   ├── 商户列表
│   └── 商户分类管理
│
├── 🛍️ 商品管理
│   ├── 商品审核
│   └── 商品列表
│
├── 📅 服务管理
│   ├── 服务审核
│   └── 服务列表
│
├── 📦 订单管理
│   ├── 商品订单
│   └── 服务预约
│
├── ⭐ 评价管理
│   └── 评价列表
│
├── 📰 内容管理
│   ├── 资讯管理
│   ├── 轮播图管理
│   └── 内容分类管理
│
└── ⚙️ 系统管理（若依自带）
    ├── 用户管理
    ├── 角色管理
    ├── 菜单管理
    └── ...
```

---

## 二、核心模块设计

### 2.1 数据概览页

**路由**：`/datacenter/overview`

#### 页面布局

```
┌──────────────────────────────────────────────────────┐
│  数据概览                        更新时间：2026-03-12 │
├──────────┬──────────┬──────────┬──────────┬──────────┤
│ 总用户数  │ 总商户数  │ 总订单数  │ 总交易额  │ 今日订单 │
│  1,200   │   25     │   580    │ ¥2,860   │   15    │
├──────────┴──────────┴──────────┴──────────┴──────────┤
│  [待审核商户: 3]  [待审核商品: 5]  [待处理异常: 1]    │
├────────────────────────┬─────────────────────────────┤
│  近7天订单趋势（折线图）│  商品分类销量分布（饼图）     │
├────────────────────────┼─────────────────────────────┤
│  近7天交易额趋势       │  商户销量TOP10               │
├────────────────────────┴─────────────────────────────┤
│  最新订单（表格，最近10条）                              │
└──────────────────────────────────────────────────────┘
```

#### 数据来源


| 指标      | 云函数接口             | 说明                                   |
| ------- | ----------------- | ------------------------------------ |
| 总用户数    | admin/getOverview | count users                          |
| 总商户数    | admin/getOverview | count merchants (status=approved)    |
| 总订单数    | admin/getOverview | count orders                         |
| 总交易额    | admin/getOverview | sum payments.amount (status=success) |
| 今日订单    | admin/getOverview | count orders (today)                 |
| 7天趋势    | admin/getOverview | group by date                        |
| 商户TOP10 | admin/getOverview | aggregate by merchantId              |


#### 后端实现

**Java Controller**：

```java
@RestController
@RequestMapping("/api/datacenter")
public class DataOverviewController {
    
    @Autowired
    private TcbClient tcbClient;
    
    @GetMapping("/overview")
    public AjaxResult getOverview() {
        // 调用云函数
        Map<String, Object> result = tcbClient.invokeFunction("admin", 
            Map.of("action", "getOverview"));
        
        if ((Integer) result.get("code") == 0) {
            return AjaxResult.success(result.get("data"));
        } else {
            return AjaxResult.error((String) result.get("message"));
        }
    }
}
```

---

### 2.2 商户入驻审核页

**路由**：`/merchant/audit`

#### 功能


| 功能   | 说明                      |
| ---- | ----------------------- |
| 列表展示 | 店铺名、申请人、学院、联系方式、提交时间、状态 |
| 筛选   | 按状态（待审核/已通过/已驳回）、学院、关键词 |
| 详情弹窗 | 查看完整申请材料、团队信息、资质图片      |
| 审核操作 | 通过（可选是否认证）、驳回（填原因）      |


#### 表格列


| 列名   | 字段                 | 说明                 |
| ---- | ------------------ | ------------------ |
| 店铺名称 | shopName           | -                  |
| 申请人  | realName           | -                  |
| 学号   | studentId          | -                  |
| 学院   | college            | -                  |
| 联系电话 | phone              | -                  |
| 团队人数 | teamMembers.length | -                  |
| 申请状态 | status             | 待审核/已通过/已驳回        |
| 提交时间 | createTime         | -                  |
| 操作   | -                  | 查看详情 / 审核通过 / 审核驳回 |


#### 审核弹窗

```
┌────────────────────────────────────┐
│  商户入驻审核                  [X] │
├────────────────────────────────────┤
│  店铺名称：创艺工坊                  │
│  申请人：李四  学号：2023020001      │
│  学院：设计学院  电话：13900139000   │
│                                    │
│  团队成员：                          │
│  ① 王五 - 技术开发                  │
│  ② 赵六 - 运营                      │
│                                    │
│  创业计划：                          │
│  主营校园文创产品，手工制作...         │
│                                    │
│  资质证明：                          │
│  [图片1] [图片2] [图片3]             │
│                                    │
│  ☑ 添加"学院认证创客"标识             │
│                                    │
│  [通过]  [驳回]                      │
│                                    │
│  驳回原因（驳回时必填）：              │
│  [________________________]          │
└────────────────────────────────────┘
```

#### 后端接口

```java
// 审核通过
@PostMapping("/audit/approve")
public AjaxResult approveMerchant(@RequestBody ApproveRequest request) {
    Map<String, Object> params = Map.of(
        "action", "approveMerchant",
        "authId", request.getAuthId(),
        "isCertified", request.getIsCertified()
    );
    
    Map<String, Object> result = tcbClient.invokeFunction("admin", params);
    
    if ((Integer) result.get("code") == 0) {
        return AjaxResult.success();
    } else {
        return AjaxResult.error((String) result.get("message"));
    }
}

// 审核驳回
@PostMapping("/audit/reject")
public AjaxResult rejectMerchant(@RequestBody RejectRequest request) {
    Map<String, Object> params = Map.of(
        "action", "rejectMerchant",
        "authId", request.getAuthId(),
        "reason", request.getReason()
    );
    
    Map<String, Object> result = tcbClient.invokeFunction("admin", params);
    // ...
}
```

---

### 2.3 商品/服务审核页

**路由**：`/product/audit`、`/service/audit`

#### 功能


| 功能   | 说明                 |
| ---- | ------------------ |
| 列表展示 | 图、名称、商户、价格、状态、提交时间 |
| 筛选   | 按分类、商户、关键词         |
| 操作   | 查看详情、通过、驳回（填原因）    |


#### 审核详情弹窗

```
┌────────────────────────────────────┐
│  商品审核                      [X] │
├────────────────────────────────────┤
│  [图片轮播区域]                     │
│                                    │
│  名称：手工明信片                    │
│  副标题：校园风景手绘系列             │
│  价格：¥15.00  原价：¥20.00         │
│  库存：200                          │
│  分类：文创                         │
│  商户：创艺工坊                      │
│                                    │
│  商品描述：                          │
│  [富文本内容展示区域]                 │
│                                    │
│  [通过]  [驳回]                      │
│  驳回原因：[________________]        │
└────────────────────────────────────┘
```

---

### 2.4 订单管理页

**路由**：`/order/order`

#### 功能


| 功能   | 说明                     |
| ---- | ---------------------- |
| 列表展示 | 订单号、商户、买家、金额、状态、核销码、时间 |
| 筛选   | 按状态、商户、日期范围、订单号搜索      |
| 详情   | 查看订单完整信息、商品列表、支付信息     |
| 异常处理 | 标记异常、强制取消（管理权限）        |
| 导出   | 导出订单Excel              |


#### 表格列


| 列名   | 字段            | 说明                  |
| ---- | ------------- | ------------------- |
| 订单号  | orderNo       | 可点击查看详情             |
| 商户名称 | merchantName  | -                   |
| 买家昵称 | buyerNickName | -                   |
| 商品摘要 | items         | 截断显示                |
| 总金额  | totalAmount   | 分转元                 |
| 支付方式 | paymentMethod | 微信/到店               |
| 订单状态 | status        | 待支付/待自提/已完成/已取消/已退款 |
| 核销码  | pickupCode    | -                   |
| 创建时间 | createTime    | -                   |
| 操作   | -             | 详情 / 标记异常           |


---

### 2.5 评价管理页

**路由**：`/review/list`

#### 功能


| 功能   | 说明                        |
| ---- | ------------------------- |
| 列表展示 | 评价者、商品/服务、评分、内容、商户回复、是否屏蔽 |
| 筛选   | 按评分、商户、是否屏蔽、日期            |
| 操作   | 屏蔽/恢复评价、查看详情（含大图）         |


#### 后端接口

```java
// 屏蔽评价
@PutMapping("/review/{reviewId}/hide")
public AjaxResult hideReview(@PathVariable String reviewId) {
    Map<String, Object> params = Map.of(
        "action", "manageReview",
        "reviewId", reviewId,
        "isHidden", true
    );
    
    Map<String, Object> result = tcbClient.invokeFunction("admin", params);
    // ...
}
```

---

### 2.6 资讯管理页

**路由**：`/content/article`

#### 功能


| 功能    | 说明                       |
| ----- | ------------------------ |
| 列表展示  | 封面图、标题、类型、作者、浏览量、状态、发布时间 |
| 筛选    | 按类型（政策/比赛/导师/活动）、状态、关键词  |
| 新增/编辑 | 富文本编辑器写文章，设置类型、封面、是否置顶   |
| 发布/下架 | 切换发布状态                   |


#### 新增/编辑弹窗

```
┌────────────────────────────────────────┐
│  新增资讯                          [X] │
├────────────────────────────────────────┤
│  标题：[________________________]       │
│  类型：[政策通知 ▼]                     │
│  作者：[________________________]       │
│  封面图：[选择图片] [预览]               │
│  摘要：[________________________]       │
│  正文：（富文本编辑器区域）               │
│  ☑ 置顶                                │
│  ○ 立即发布  ○ 保存为草稿               │
│         [取消]  [保存]                   │
└────────────────────────────────────────┘
```

---

## 三、腾讯云开发对接层

### 3.1 TcbClient 实现

```java
package com.ruoyi.project.tencentcloud;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import java.util.Map;
import java.util.HashMap;

@Component
public class TcbClient {
    
    @Value("${tencentcloud.tcb.envId}")
    private String envId;
    
    @Value("${tencentcloud.tcb.secretId}")
    private String secretId;
    
    @Value("${tencentcloud.tcb.secretKey}")
    private String secretKey;
    
    /**
     * 调用云函数
     * @param functionName 云函数名
     * @param params 参数
     * @return 云函数返回结果
     */
    public Map<String, Object> invokeFunction(String functionName, Map<String, Object> params) {
        try {
            // 1. 获取 access_token
            String accessToken = getAccessToken();
            
            // 2. 构造请求
            String url = "https://tcb-api.tencentcloudapi.com";
            Map<String, Object> requestBody = new HashMap<>();
            requestBody.put("env", envId);
            requestBody.put("name", functionName);
            requestBody.put("params", params);
            
            // 3. 发送 HTTP 请求
            HttpClient client = HttpClient.newBuilder().build();
            HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(url))
                .header("Authorization", "Bearer " + accessToken)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(JsonUtils.toJson(requestBody)))
                .build();
            
            HttpResponse<String> response = client.send(request, 
                HttpResponse.BodyHandlers.ofString());
            
            // 4. 解析返回
            return JsonUtils.fromJson(response.body(), Map.class);
            
        } catch (Exception e) {
            throw new RuntimeException("调用云函数失败: " + e.getMessage(), e);
        }
    }
    
    /**
     * 获取 access_token
     */
    private String getAccessToken() {
        // 使用小程序 AppID + AppSecret 获取
        // 缓存 token，避免频繁请求
        // ...
    }
}
```

### 3.2 配置项（application.yml）

```yaml
# 腾讯云开发配置
tencentcloud:
  tcb:
    envId: your-env-id
    secretId: your-secret-id
    secretKey: your-secret-key
    # 小程序配置（用于获取access_token）
    appId: wxXXXXXXXX
    appSecret: your-app-secret
```

---

## 四、前端 Vue 页面开发清单

### 4.1 需要新建的 Vue 文件

```
src/views/
├── datacenter/
│   ├── overview/index.vue              # 数据概览（含ECharts图表）
│   └── payment/index.vue               # 交易记录列表
│
├── merchant/
│   ├── audit/index.vue                 # 入驻审核列表
│   ├── audit/components/AuditDialog.vue # 审核弹窗
│   └── list/index.vue                  # 商户列表
│
├── product/
│   ├── audit/index.vue                 # 商品审核
│   ├── audit/components/AuditDialog.vue # 审核弹窗
│   └── list/index.vue                  # 商品列表
│
├── service/
│   ├── audit/index.vue                 # 服务审核
│   └── list/index.vue                  # 服务列表
│
├── order/
│   ├── order/index.vue                 # 商品订单列表
│   ├── order/components/DetailDialog.vue # 订单详情弹窗
│   └── booking/index.vue               # 服务预约列表
│
├── review/
│   └── list/index.vue                  # 评价列表
│
└── content/
    ├── article/index.vue               # 资讯列表
    ├── article/components/ArticleForm.vue # 新增/编辑表单
    └── banner/index.vue                # 轮播图管理
```

### 4.2 API 文件

```
src/api/
├── datacenter.js
├── merchant.js
├── product.js
├── service.js
├── order.js
├── review.js
└── content.js
```

**示例**：

```javascript
// src/api/merchant.js
import request from '@/utils/request'

// 获取入驻审核列表
export function getAuditList(params) {
  return request({
    url: '/api/merchant/audit/list',
    method: 'get',
    params
  })
}

// 审核通过
export function approveMerchant(data) {
  return request({
    url: '/api/merchant/audit/approve',
    method: 'post',
    data
  })
}

// 审核驳回
export function rejectMerchant(data) {
  return request({
    url: '/api/merchant/audit/reject',
    method: 'post',
    data
  })
}
```

---

## 五、角色与权限设计

### 5.1 新增角色


| 角色    | 标识       | 说明                  |
| ----- | -------- | ------------------- |
| 超级管理员 | admin    | 拥有全部权限              |
| 运营人员  | operator | 数据查看、商户审核、内容管理、评价管理 |
| 内容编辑  | editor   | 仅内容管理（资讯、轮播图）       |
| 财务人员  | finance  | 仅数据中心（交易记录、导出）      |


### 5.2 权限标识矩阵

```
权限标识                          admin  operator  editor  finance
───────────────────────────────────────────────────────────────
datacenter:overview:list            ✅      ✅        ❌      ✅
datacenter:payment:list             ✅      ❌        ❌      ✅
merchant:audit:list                 ✅      ✅        ❌      ❌
merchant:audit:approve              ✅      ✅        ❌      ❌
product:audit:list                  ✅      ✅        ❌      ❌
order:order:list                    ✅      ✅        ❌      ❌
review:list:list                    ✅      ✅        ❌      ❌
content:article:list                ✅      ✅        ✅      ❌
content:article:add                 ✅      ✅        ✅      ❌
```

---

## 六、开发优先级排序


| 优先级          | 模块          | 原因                |
| ------------ | ----------- | ----------------- |
| **P0 - 第一批** | 商户入驻审核      | 没有商户就没有内容，必须最先能审核 |
| **P0**       | 商户列表        | 管理已入驻商户           |
| **P0**       | 商品审核 + 服务审核 | 商户上架内容后需要审核才能展示   |
| **P0**       | 资讯管理        | 首页和资讯板块需要有内容      |
| **P0**       | 轮播图管理       | 首页Banner          |
| **P1 - 第二批** | 数据概览        | 运营需要看数据           |
| **P1**       | 商品订单 + 服务预约 | 监控异常订单            |
| **P1**       | 交易记录        | 财务对账              |
| **P1**       | 评价管理        | 处理不当评价            |
| **P2 - 第三批** | 商户分类 / 内容分类 | 补充基础数据管理          |


---

## 七、开发量估算


| 模块     | 后端接口数     | 前端页面数     | 预估工时     |
| ------ | --------- | --------- | -------- |
| 腾讯云对接层 | -         | -         | 2天       |
| 商户入驻审核 | 4         | 2         | 1.5天     |
| 商户列表   | 4         | 2         | 1天       |
| 商品审核   | 3         | 2         | 1天       |
| 商品列表   | 2         | 2         | 0.5天     |
| 服务审核   | 3         | 2         | 1天       |
| 服务列表   | 2         | 2         | 0.5天     |
| 商品订单   | 4         | 2         | 1天       |
| 服务预约   | 3         | 2         | 1天       |
| 评价管理   | 3         | 2         | 0.5天     |
| 资讯管理   | 6         | 2         | 1.5天     |
| 轮播图管理  | 4         | 2         | 0.5天     |
| 分类管理   | 4         | 2         | 0.5天     |
| 数据概览   | 2         | 1         | 2天（含图表）  |
| 交易记录   | 3         | 1         | 1天       |
| **合计** | **47个接口** | **26个页面** | **约17天** |


---

*文档版本：V1.0 | 日期：2026-03-12*