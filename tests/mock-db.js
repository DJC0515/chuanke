/**
 * 为 canOpenidManageMerchant 构造最小链式 mock（仅测试用）
 * @param {{ merchants?: Record<string, object>, relations?: object[], users?: object[] }} cfg
 */
function createMockDb(cfg = {}) {
  const merchants = cfg.merchants || {}
  const relations = cfg.relations || []
  const users = cfg.users || []

  return {
    collection(name) {
      if (name === 'merchants') {
        return {
          doc(id) {
            return {
              get: async () => {
                const m = merchants[String(id)]
                if (!m) return { data: null }
                return { data: m }
              }
            }
          }
        }
      }
      if (name === 'user_shop_relations') {
        return {
          where() {
            return {
              limit() {
                return {
                  get: async () => ({ data: relations })
                }
              }
            }
          }
        }
      }
      if (name === 'users') {
        return {
          where() {
            return {
              limit() {
                return {
                  get: async () => ({ data: users })
                }
              }
            }
          }
        }
      }
      throw new Error(`未 mock 的集合: ${name}`)
    }
  }
}

module.exports = { createMockDb }
