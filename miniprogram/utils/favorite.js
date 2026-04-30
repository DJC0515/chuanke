const FAVORITE_KEY = 'favoriteProducts'
const FAVORITE_LIMIT = 100

function normalizeBizType(value) {
  return value === 'service' ? 'service' : 'product'
}

function buildFavoriteKey(item) {
  return `${normalizeBizType(item && item.bizType)}:${String(item && item._id || '')}`
}

function normalizeFavoriteList(rawList) {
  if (!Array.isArray(rawList)) return []
  const map = new Map()
  rawList.forEach((item) => {
    if (!item || !item._id) return
    const id = String(item._id)
    if (!id) return
    const bizType = normalizeBizType(item.bizType)
    const image = item.image || ((Array.isArray(item.images) && item.images[0]) || '') || item.coverImage || ''
    const normalized = {
      _id: id,
      bizType,
      name: item.name || '',
      subtitle: item.subtitle || '',
      price: Number(item.price || 0),
      image,
      merchantName: item.merchantName || '',
      updateTime: Number(item.updateTime || 0)
    }
    map.set(buildFavoriteKey(normalized), normalized)
  })
  return Array.from(map.values())
    .sort((a, b) => b.updateTime - a.updateTime)
    .slice(0, FAVORITE_LIMIT)
}

function getFavoriteList() {
  return normalizeFavoriteList(wx.getStorageSync(FAVORITE_KEY) || [])
}

function saveFavoriteList(list) {
  const normalized = normalizeFavoriteList(list)
  wx.setStorageSync(FAVORITE_KEY, normalized)
  return normalized
}

function isFavoriteProduct(productId) {
  if (!productId) return false
  const id = String(productId)
  return getFavoriteList().some((item) => item._id === id && normalizeBizType(item.bizType) === 'product')
}

function toggleFavoriteProduct(detail) {
  if (!detail || !detail._id) {
    return { changed: false, isFavorite: false, list: getFavoriteList() }
  }
  const id = String(detail._id)
  const list = getFavoriteList()
  const exists = list.some((item) => item._id === id && normalizeBizType(item.bizType) === 'product')
  if (exists) {
    const next = saveFavoriteList(list.filter((item) => !(item._id === id && normalizeBizType(item.bizType) === 'product')))
    return { changed: true, isFavorite: false, list: next }
  }
  const item = {
    _id: id,
    bizType: 'product',
    name: detail.name || '',
    subtitle: detail.subtitle || '',
    price: Number(detail.price || 0),
    image: (detail.images && detail.images[0]) || '',
    merchantName: (detail.merchant && detail.merchant.name) || '',
    updateTime: Date.now()
  }
  const next = saveFavoriteList([item].concat(list))
  return { changed: true, isFavorite: true, list: next }
}

function removeFavoriteProduct(productId) {
  if (!productId) return getFavoriteList()
  const id = String(productId)
  return saveFavoriteList(getFavoriteList().filter((item) => !(item._id === id && normalizeBizType(item.bizType) === 'product')))
}

function isFavoriteService(serviceId) {
  if (!serviceId) return false
  const id = String(serviceId)
  return getFavoriteList().some((item) => item._id === id && normalizeBizType(item.bizType) === 'service')
}

function toggleFavoriteService(detail) {
  if (!detail || !detail._id) {
    return { changed: false, isFavorite: false, list: getFavoriteList() }
  }
  const id = String(detail._id)
  const list = getFavoriteList()
  const exists = list.some((item) => item._id === id && normalizeBizType(item.bizType) === 'service')
  if (exists) {
    const next = saveFavoriteList(list.filter((item) => !(item._id === id && normalizeBizType(item.bizType) === 'service')))
    return { changed: true, isFavorite: false, list: next }
  }
  const item = {
    _id: id,
    bizType: 'service',
    name: detail.name || '',
    subtitle: detail.subtitle || '',
    price: Number(detail.price || 0),
    image: detail.coverImage || '',
    merchantName: (detail.merchant && detail.merchant.name) || '',
    updateTime: Date.now()
  }
  const next = saveFavoriteList([item].concat(list))
  return { changed: true, isFavorite: true, list: next }
}

function removeFavoriteService(serviceId) {
  if (!serviceId) return getFavoriteList()
  const id = String(serviceId)
  return saveFavoriteList(getFavoriteList().filter((item) => !(item._id === id && normalizeBizType(item.bizType) === 'service')))
}

module.exports = {
  FAVORITE_LIMIT,
  getFavoriteList,
  saveFavoriteList,
  isFavoriteProduct,
  toggleFavoriteProduct,
  removeFavoriteProduct,
  isFavoriteService,
  toggleFavoriteService,
  removeFavoriteService
}
