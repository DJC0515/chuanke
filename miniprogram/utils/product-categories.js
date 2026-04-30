/**
 * 实物品类：与商城「找一找」网格一致（不含「更多」）
 * 存库的 categoryId 为简短英文 id，与 pages/product/list 中 MALL_CATEGORY_GRID_DEF 的 id 一致
 */

const PRODUCT_CATEGORY_OPTIONS = [
  { id: 'cultural', label: '文创' },
  { id: 'daily', label: '百货' },
  { id: 'food', label: '餐饮' },
  { id: 'tech', label: '技术' },
  { id: 'study', label: '学习' },
  { id: 'second', label: '二手' },
  { id: 'sports', label: '运动' },
  { id: 'fashion', label: '服饰' },
  { id: 'booking', label: '预约' }
]

/** 实物发布可选（不含「预约」；预约仅用于服务） */
const PRODUCT_CATEGORY_OPTIONS_PHYSICAL = PRODUCT_CATEGORY_OPTIONS.filter((x) => x.id !== 'booking')

const CANONICAL_IDS = PRODUCT_CATEGORY_OPTIONS.map((x) => x.id)

const PHYSICAL_CATEGORY_IDS = PRODUCT_CATEGORY_OPTIONS_PHYSICAL.map((x) => x.id)

/** 历史/演示用 id → 现物品类 id（编辑旧数据时映射到正确下标） */
const LEGACY_CATEGORY_MAP = {
  cat_001: 'cultural',
  cat_002: 'daily',
  cat_003: 'food',
  cat_004: 'tech',
  cat_005: 'booking',
  cat_006: 'study',
  cat_007: 'sports',
  cat_culture: 'cultural',
  cat_cultural: 'cultural',
  cat_digital: 'tech',
  cat_life: 'daily',
  cat_study: 'study',
  cat_food: 'food',
  cat_second: 'second',
  cat_sports: 'sports',
  cat_fashion: 'fashion',
  cat_booking: 'booking'
}

function normalizeProductCategoryId(raw) {
  const s = String(raw || '').trim()
  if (!s) return 'cultural'
  if (CANONICAL_IDS.indexOf(s) >= 0) return s
  if (LEGACY_CATEGORY_MAP[s]) return LEGACY_CATEGORY_MAP[s]
  return 'cultural'
}

/** 根据存库的 categoryId 得到「分类」选择器下标（含预约，用于全量表） */
function categoryIndexByCanonicalId(id) {
  const c = normalizeProductCategoryId(id)
  const i = CANONICAL_IDS.indexOf(c)
  return i >= 0 ? i : 0
}

/**
 * 实物发布页：下标仅对应 PRODUCT_CATEGORY_OPTIONS_PHYSICAL
 * 若存库为「预约」或非法值，回退为 0（文创）
 */
function categoryIndexForPhysicalPicker(rawId) {
  const c = normalizeProductCategoryId(rawId)
  if (c === 'booking') return 0
  const i = PHYSICAL_CATEGORY_IDS.indexOf(c)
  return i >= 0 ? i : 0
}

/** 服务预约在库内固定使用的 categoryId */
const SERVICE_CATEGORY_ID = 'booking'

module.exports = {
  PRODUCT_CATEGORY_OPTIONS,
  PRODUCT_CATEGORY_OPTIONS_PHYSICAL,
  CANONICAL_IDS,
  normalizeProductCategoryId,
  categoryIndexByCanonicalId,
  categoryIndexForPhysicalPicker,
  SERVICE_CATEGORY_ID
}
