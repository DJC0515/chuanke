/**
 * 将 cloud/functions/common/financeLedger.js 复制到依赖云函数目录，保持单源维护。
 * 用法：在项目根目录执行 node scripts/sync-finance-ledger.js
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const src = path.join(root, 'cloud', 'functions', 'common', 'financeLedger.js')
const targets = ['order', 'booking', 'finance']

if (!fs.existsSync(src)) {
  console.error('missing', src)
  process.exit(1)
}

const content = fs.readFileSync(src, 'utf8')
for (const t of targets) {
  const dest = path.join(root, 'cloud', 'functions', t, 'financeLedger.js')
  fs.writeFileSync(dest, content, 'utf8')
  console.log('ok', dest)
}
