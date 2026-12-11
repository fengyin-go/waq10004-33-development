import {
  acceptSegmentAction,
  changeScope,
  createOrder,
  readRouteState,
  reconfirmScope,
  subscribe,
} from './src/domain/supplement-store'
import {
  eastStatus,
  eastStatusForOrder,
  formatAt,
  orderStatus,
  pad2,
  segmentName,
} from './src/domain/supplement'

const profileHost = document.querySelector('#profile')
const resultHost = document.querySelector('#result')
const openButton = document.querySelector('#open')
const loadState = document.querySelector('#load-state')

let attempt = 0
let loading = false
let loadedOnce = false
let lastErrorText = ''
let state = readRouteState()
let lastOrdersSignature = ''

const REASON_FALLBACK = '剖面脚本加载中断，未能取到沿线剖面'

function setLoadState(text, isError) {
  if (!loadState) return
  loadState.textContent = text
  loadState.className = isError ? 'error-text' : 'desk-muted'
}

function describeError(error) {
  const raw = error && error.message ? String(error.message) : String(error || '')
  if (!raw) return REASON_FALLBACK
  if (/Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i.test(raw)) {
    return '剖面脚本加载中断（网络请求未完成）'
  }
  if (/offline|network|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|Failed to fetch|NetworkError/i.test(raw)) {
    return '网络连接中断，剖面脚本未能下载'
  }
  return raw
}

function clearElement(node) {
  if (node) node.replaceChildren()
}

function renderFailure(error) {
  clearElement(profileHost)
  lastErrorText = describeError(error)
  const box = document.createElement('div')
  box.className = 'desk-error'
  box.setAttribute('role', 'alert')
  box.setAttribute('data-testid', 'profile-error')

  const title = document.createElement('p')
  title.style.margin = '0 0 6px'
  const strong = document.createElement('strong')
  strong.textContent = '北岭步道沿线剖面加载失败'
  title.append(strong)

  const reason = document.createElement('p')
  reason.style.margin = '0 0 6px'
  reason.textContent = `失败原因：${lastErrorText}`

  const route = document.createElement('p')
  route.className = 'desk-muted'
  route.style.margin = '0 0 6px'
  route.setAttribute('data-testid', 'failure-route')
  route.textContent = '原路线：北岭步道（北坡 116–238 米 / 山脊 238–351 米 / 东谷 351–127 米）'

  const note = document.createElement('p')
  note.className = 'desk-muted'
  note.style.margin = '0 0 10px'
  note.textContent = '本次未取到任何剖面行，结果区保持为空。'

  const retry = document.createElement('button')
  retry.className = 'btn primary'
  retry.type = 'button'
  retry.setAttribute('data-testid', 'retry-profile')
  retry.textContent = '重新加载剖面'
  retry.addEventListener('click', () => loadProfile())

  box.append(title, reason, route, note, retry)
  profileHost.append(box)
  setLoadState('剖面加载中断，可重新加载', true)

  refreshState()
  const hasPriorWork = state.orders.length > 0 || state.receipts.length > 0
  if (!loadedOnce && !hasPriorWork) {
    // 冷开图册、从未成功查过剖面：故障期结果区不放任何交办信息。
    resultHost.hidden = true
    clearElement(resultHost)
    return
  }
  // 已经成功查过剖面，或浏览器里已有之前的补测接件：重试失败也只标注本次未连通，
  // 下方继续展示原来的三段剖面与接件记录，不能把以前的接件当空数据。
  renderResult(
    loadedOnce ? '本次重试仍未连通，下方保留上一次已加载的三段剖面与补测办理结果。' : '本次未能重新加载剖面，下方保留已保存的三段补测办理记录。',
  )
}

async function importProfile() {
  attempt += 1
  // 剖面脚本不在图册首屏加载：只有点击「查看沿线剖面」时才按运行时的地址去取。
  // 取到源码后用一次性 Blob 模块执行，这样浏览器不会把一次失败的动态导入缓存住，
  // 断网恢复后重试一定能重新发起请求。
  const url = new URL('profile.js', document.baseURI)
  const response = await fetch(url.href, { cache: 'no-store' })
  if (!response.ok) {
    throw new Error(`剖面脚本请求失败（HTTP ${response.status}）`)
  }
  const source = await response.text()
  const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  try {
    return await import(/* @vite-ignore */ blobUrl)
  } finally {
    URL.revokeObjectURL(blobUrl)
  }
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('剖面脚本请求超时，网络仍未恢复')), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function loadProfile() {
  if (loading) return
  loading = true
  openButton.disabled = true
  openButton.textContent = '正在加载…'
  setLoadState('正在加载沿线剖面…', false)
  // 从未成功加载过时，结果区始终为空：加载中、加载失败都不展示交办信息。
  if (!loadedOnce) {
    resultHost.hidden = true
    clearElement(resultHost)
  }
  try {
    const module = await withTimeout(importProfile(), 8000)
    const count = module.renderProfile(profileHost)
    loadedOnce = true
    setLoadState(`剖面已加载：北坡、山脊、东谷，共 ${count} 段`, false)
    openButton.textContent = '重新查看沿线剖面'
    renderResult()
  } catch (error) {
    renderFailure(error)
  } finally {
    loading = false
    openButton.disabled = false
    if (openButton.textContent === '正在加载…') {
      openButton.textContent = loadedOnce ? '重新查看沿线剖面' : '查看沿线剖面'
    }
  }
}

function badge(text, kind) {
  const span = document.createElement('span')
  span.className = `desk-badge${kind ? ` ${kind}` : ''}`
  span.textContent = text
  return span
}

function field(labelText, input) {
  const label = document.createElement('label')
  label.className = 'desk-field'
  const span = document.createElement('span')
  span.textContent = labelText
  label.append(span, input)
  return label
}

function textInput(value, testid, placeholder) {
  const input = document.createElement('input')
  input.type = 'text'
  input.value = value
  input.placeholder = placeholder || ''
  input.setAttribute('data-testid', testid)
  return input
}

function refreshState() {
  state = readRouteState()
}

function renderResult(staleText) {
  refreshState()
  resultHost.hidden = false
  clearElement(resultHost)
  if (staleText) {
    const host = document.createElement('div')
    host.setAttribute('data-testid', 'stale-host')
    const stale = document.createElement('div')
    stale.className = 'desk-stale'
    stale.setAttribute('data-testid', 'stale-note')
    stale.textContent = staleText
    host.append(stale)
    resultHost.append(host)
  }

  const summary = document.createElement('section')
  summary.className = 'desk-card'
  summary.setAttribute('data-testid', 'profile-summary')
  const heading = document.createElement('h2')
  heading.style.fontSize = '18px'
  heading.style.margin = '0 0 6px'
  heading.textContent = '沿线剖面结果'
  const summaryText = document.createElement('p')
  summaryText.className = 'desk-loaded'
  summaryText.setAttribute('data-testid', 'profile-summary-text')
  summaryText.textContent = loadedOnce
    ? '北岭步道三段实测剖面均已加载：北坡、山脊、东谷。'
    : '本次未重新加载剖面，以下为本机保存的北岭步道三段补测办理记录（北坡、山脊、东谷）。'
  summary.append(heading, summaryText)
  resultHost.append(summary)

  const supplement = document.createElement('section')
  supplement.className = 'desk-card'
  supplement.setAttribute('data-testid', 'supplement-panel')

  const title = document.createElement('h2')
  title.style.fontSize = '18px'
  title.style.margin = '0 0 6px'
  title.textContent = '同路线补测办理'
  const hint = document.createElement('p')
  hint.className = 'desk-muted'
  hint.style.margin = '0 0 8px'
  hint.textContent =
    '剖面加载中断后可在这里开具补测受理单；现场接手会占用对应区段，监测样地领取同一张单时不会把已接手区段再派一遍。'

  const teamInput = textInput('另一班', 'desk-team', '输入现场班组')
  const teamField = field('现场班组', teamInput)
  const reasonInput = textInput('沿线剖面加载中断，需补测', 'order-reason', '补测原因')
  const reasonField = field('补测原因', reasonInput)
  const createButton = document.createElement('button')
  createButton.className = 'btn primary'
  createButton.type = 'button'
  createButton.setAttribute('data-testid', 'create-order')
  createButton.textContent = '开具同路线补测受理单'
  const createMsg = document.createElement('p')
  createMsg.className = 'desk-muted'
  createMsg.setAttribute('data-testid', 'create-message')
  createMsg.style.margin = '8px 0 0'
  createButton.addEventListener('click', () => {
    const result = createOrder({
      reason: reasonInput.value.trim() || '沿线剖面加载中断，需补测',
      source: '现场路线图册',
      createdBy: teamInput.value.trim() || '现场班组',
    })
    if (result.ok) {
      createMsg.textContent = `${result.message}，可在监测样地领取。`
      refreshState()
      renderResult()
    } else {
      createMsg.textContent = result.message
    }
  })

  const actions = document.createElement('div')
  actions.className = 'desk-actions'
  actions.append(teamField, reasonField, createButton)
  supplement.append(title, hint, actions, createMsg)

  const scopeActions = document.createElement('div')
  scopeActions.className = 'desk-actions'
  scopeActions.style.marginTop = '6px'
  const scopeNote = document.createElement('span')
  scopeNote.className = 'desk-muted'
  scopeNote.setAttribute('data-testid', 'desk-scope-note')
  scopeNote.textContent = `本轮范围第 ${state.scopeVersion} 版：纳入 ${state.scopeSegmentNos
    .map((no) => `${pad2(no)} ${segmentName(no)}`)
    .join('、') || '无'}`
  const changeButton = document.createElement('button')
  changeButton.className = 'btn ghost'
  changeButton.type = 'button'
  changeButton.setAttribute('data-testid', 'desk-scope-change')
  changeButton.textContent = '本轮范围变更（东谷待重新确认）'
  changeButton.addEventListener('click', () => {
    changeScope()
    refreshState()
    renderResult()
  })
  const reconfirmButton = document.createElement('button')
  reconfirmButton.className = 'btn ghost'
  reconfirmButton.type = 'button'
  reconfirmButton.setAttribute('data-testid', 'desk-scope-reconfirm')
  reconfirmButton.textContent = '重新确认东谷纳入'
  reconfirmButton.addEventListener('click', () => {
    reconfirmScope()
    refreshState()
    renderResult()
  })
  scopeActions.append(scopeNote, changeButton, reconfirmButton)
  supplement.append(scopeActions)

  const manualTitle = document.createElement('p')
  manualTitle.className = 'desk-muted'
  manualTitle.style.margin = '14px 0 4px'
  manualTitle.textContent = `现场接手（当前班组以「${teamInput.value.trim() || '另一班'}」为准；同一区段只保留第一份接手回执）`
  teamInput.addEventListener('input', () => {
    manualTitle.textContent = `现场接手（当前班组以「${teamInput.value.trim() || '另一班'}」为准；同一区段只保留第一份接手回执）`
  })
  supplement.append(manualTitle)

  const segmentList = document.createElement('div')
  segmentList.setAttribute('data-testid', 'desk-segments')
  for (const segment of state.segments) {
    const row = document.createElement('div')
    row.className = 'desk-seg'
    row.setAttribute('data-segment', String(segment.no))
    row.setAttribute('data-owner', segment.owner || '')
    row.setAttribute('data-status', segment.status)
    const label = document.createElement('strong')
    label.textContent = `${pad2(segment.no)} ${segment.name}`
    const meta = document.createElement('span')
    meta.className = 'desk-muted'
    meta.textContent = `${segment.start}–${segment.end} 米 · 剖面 ${segment.profileNo}`
    const status = badge(segment.status, segment.status === '已办' ? 'done' : segment.owner ? 'owned' : '')
    const owner = document.createElement('span')
    owner.className = 'desk-muted'
    owner.setAttribute('data-testid', `desk-owner-${segment.no}`)
    owner.textContent = segment.owner
      ? `接手班组：${segment.owner}（回执 ${segment.receiptNo || '—'}）`
      : '尚无班组接手'
    row.append(label, meta, status, owner)
    if (!segment.owner) {
      const accept = document.createElement('button')
      accept.className = 'btn'
      accept.type = 'button'
      accept.setAttribute('data-testid', `desk-accept-${segment.no}`)
      accept.textContent = `接手${segment.name}`
      accept.addEventListener('click', () => {
        const result = acceptSegmentAction(segment.no, teamInput.value.trim() || '另一班')
        const message = document.createElement('span')
        message.className = result.ok ? 'desk-muted' : 'error-text'
        message.setAttribute('data-testid', `desk-accept-message-${segment.no}`)
        message.textContent = result.message
        row.append(message)
        refreshState()
        renderResult()
      })
      row.append(accept)
    }
    if (segment.owner && segment.status !== '已办') {
      const done = document.createElement('span')
      done.className = 'desk-muted'
      done.textContent = `接手时间 ${formatAt(segment.acceptedAt)}`
      row.append(done)
    }
    segmentList.append(row)
  }
  supplement.append(segmentList)

  const east = eastStatus(state)
  const eastLine = document.createElement('p')
  eastLine.style.margin = '10px 0 0'
  eastLine.setAttribute('data-testid', 'desk-east-status')
  eastLine.setAttribute('data-code', east.code)
  eastLine.textContent = east.label
  supplement.append(eastLine)

  resultHost.append(supplement)

  const ordersBox = document.createElement('section')
  ordersBox.className = 'desk-card'
  ordersBox.setAttribute('data-testid', 'desk-orders')
  const ordersTitle = document.createElement('h2')
  ordersTitle.style.fontSize = '18px'
  ordersTitle.style.margin = '0 0 6px'
  ordersTitle.textContent = '本路线的补测受理单'
  ordersBox.append(ordersTitle)
  if (!state.orders.length) {
    const empty = document.createElement('p')
    empty.className = 'desk-muted'
    empty.setAttribute('data-testid', 'desk-orders-empty')
    empty.textContent = '尚未开具补测受理单，可点击上方按钮为本路线开具。'
    ordersBox.append(empty)
  }
  for (const order of [...state.orders].reverse()) {
    const card = document.createElement('article')
    card.className = 'desk-order'
    card.setAttribute('data-order', order.orderNo)
    const line = document.createElement('p')
    line.style.margin = '0 0 4px'
    const code = document.createElement('code')
    code.textContent = order.orderNo
    const statusText = orderStatus(state, order)
    line.append(code, document.createTextNode(` · ${order.routeName} · ${statusText}`))
    const meta = document.createElement('p')
    meta.className = 'desk-muted'
    meta.style.margin = '0 0 4px'
    meta.textContent = `原因：${order.reason} · 开具：${formatAt(order.createdAt)} · 第 ${order.scopeVersion} 版范围`
    const segments = document.createElement('p')
    segments.className = 'desk-muted'
    segments.style.margin = '0 0 4px'
    segments.textContent = `原申请范围：${order.originalSegments
      .map((item) => `${pad2(item.no)} ${item.name}`)
      .join('、')}`
    const eastLineOrder = document.createElement('p')
    eastLineOrder.style.margin = '0'
    eastLineOrder.setAttribute('data-testid', `desk-order-east-${order.orderNo}`)
    eastLineOrder.textContent = eastStatusForOrder(state, order).label
    card.append(line, meta, segments, eastLineOrder)
    if (order.claims.length) {
      const claims = document.createElement('p')
      claims.className = 'desk-muted'
      claims.style.margin = '4px 0 0'
      claims.setAttribute('data-testid', `desk-claims-${order.orderNo}`)
      claims.textContent = `领取记录：${order.claims
        .map((claim) => `${claim.claimant}（${claim.claimNo}）`)
        .join('、')}`
      card.append(claims)
    }
    ordersBox.append(card)
  }
  resultHost.append(ordersBox)
}

openButton.addEventListener('click', () => loadProfile())

if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    refreshState()
    const hasPriorWork = state.orders.length > 0 || state.receipts.length > 0
    if (!loadedOnce && !hasPriorWork) return
    const signature = JSON.stringify(state.receipts.map((item) => item.receiptNo).sort())
    if (signature !== lastOrdersSignature) {
      lastOrdersSignature = signature
      renderResult(loadedOnce ? undefined : '本次未能重新加载剖面，下方保留已保存的三段补测办理记录。')
    }
  })
  subscribe(() => {
    refreshState()
    const hasPriorWork = state.orders.length > 0 || state.receipts.length > 0
    if (!loadedOnce && !hasPriorWork) return
    lastOrdersSignature = JSON.stringify(state.receipts.map((item) => item.receiptNo).sort())
    renderResult(loadedOnce ? undefined : '本次未能重新加载剖面，下方保留已保存的三段补测办理记录。')
  })
}
