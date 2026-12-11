/**
 * 现场路线图册与监测样地之间的补测受理逻辑。
 *
 * 这里只放纯数据计算：图册、监测样地和测试都调用同一套规则，
 * 避免出现「图册上显示北坡已接手、领取时又派一遍」的分叉。
 * 状态由 supplement-store.ts 负责落盘，写入时会重新读取并加锁。
 */

export type SegmentDefinition = {
  no: number
  name: string
  start: number
  end: number
  profileNo: string
}

export type SegmentStatus = '未接手' | '已接手' | '已办'

export type RouteSegmentState = SegmentDefinition & {
  owner: string | null
  status: SegmentStatus
  acceptedAt: string | null
  receiptNo: string | null
}

export type ReceiptKind = '现场接手' | '领取派单' | '办结'

export type SegmentReceipt = {
  receiptNo: string
  kind: ReceiptKind
  routeName: string
  orderNo: string | null
  segmentNo: number
  segmentName: string
  team: string
  at: string
}

export type ClaimExclusion = {
  no: number
  name: string
  reason: string
}

export type SupplementClaim = {
  claimNo: string
  claimant: string
  at: string
  included: number[]
  excluded: ClaimExclusion[]
  reconfirm: number[]
}

export type SupplementOrder = {
  orderNo: string
  routeId: string
  routeName: string
  source: string
  reason: string
  createdAt: string
  createdBy: string
  originalSegments: SegmentDefinition[]
  scopeVersion: number
  claims: SupplementClaim[]
}

export type RouteState = {
  version: number
  routeId: string
  routeName: string
  scopeVersion: number
  scopeSegmentNos: number[]
  eastNeedsReconfirm: boolean
  scopeChangedAt: string | null
  segments: RouteSegmentState[]
  orders: SupplementOrder[]
  receipts: SegmentReceipt[]
  seq: number
}

export const ROUTE_ID = 'beiling-trail'
export const ROUTE_NAME = '北岭步道'
export const ROUTE_CODE = 'BL'

/** 三段路线的原编号固定不变；补测、交接和办结都沿用它。 */
export const SEGMENT_DEFS: SegmentDefinition[] = [
  { no: 1, name: '北坡', start: 116, end: 238, profileNo: 'SOIL-0001' },
  { no: 2, name: '山脊', start: 238, end: 351, profileNo: 'SOIL-0002' },
  { no: 3, name: '东谷', start: 351, end: 127, profileNo: 'SOIL-0003' },
]

export function segmentDef(no: number): SegmentDefinition | undefined {
  return SEGMENT_DEFS.find((item) => item.no === no)
}

export function segmentName(no: number): string {
  return segmentDef(no)?.name ?? `第${no}段`
}

export function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function createInitialState(): RouteState {
  return {
    version: 0,
    routeId: ROUTE_ID,
    routeName: ROUTE_NAME,
    scopeVersion: 1,
    scopeSegmentNos: SEGMENT_DEFS.map((item) => item.no),
    eastNeedsReconfirm: false,
    scopeChangedAt: null,
    segments: SEGMENT_DEFS.map((item) => ({
      ...item,
      owner: null,
      status: '未接手',
      acceptedAt: null,
      receiptNo: null,
    })),
    orders: [],
    receipts: [],
    seq: 0,
  }
}

export function cloneState(state: RouteState): RouteState {
  return JSON.parse(JSON.stringify(state)) as RouteState
}

function dateStamp(at: string): string {
  return at.slice(0, 10).replace(/-/g, '')
}

function ensureReceipt(state: RouteState, receipt: SegmentReceipt): SegmentReceipt {
  const existing = state.receipts.find((item) => item.receiptNo === receipt.receiptNo)
  if (existing) return existing
  state.receipts.push(receipt)
  return receipt
}

export function dedupeReceipts(receipts: SegmentReceipt[]): SegmentReceipt[] {
  const seen = new Set<string>()
  return receipts.filter((item) => {
    if (seen.has(item.receiptNo)) return false
    seen.add(item.receiptNo)
    return true
  })
}

export type CreateOrderInput = {
  reason: string
  source?: string
  createdBy?: string
  at?: string
}

export function createSupplementOrder(
  state: RouteState,
  input: CreateOrderInput,
): { state: RouteState; order: SupplementOrder } {
  const next = cloneState(state)
  const at = input.at ?? nowIso()
  const seq = next.seq + 1
  next.seq = seq
  const order: SupplementOrder = {
    orderNo: `CS-${dateStamp(at)}-${String(seq).padStart(3, '0')}`,
    routeId: next.routeId,
    routeName: next.routeName,
    source: input.source ?? '现场路线图册',
    reason: input.reason,
    createdAt: at,
    createdBy: input.createdBy ?? '原班',
    // 原申请范围在这里定格：之后路线范围怎么调，这张单仍能按原编号查回三段。
    originalSegments: next.segments.map((segment) => ({
      no: segment.no,
      name: segment.name,
      start: segment.start,
      end: segment.end,
      profileNo: segment.profileNo,
    })),
    scopeVersion: next.scopeVersion,
    claims: [],
  }
  next.orders.push(order)
  next.version += 1
  return { state: next, order }
}

export type AcceptSegmentInput = {
  segmentNo: number
  team: string
  at?: string
}

export type AcceptSegmentResult = {
  state: RouteState
  ok: boolean
  duplicated?: boolean
  message: string
  receipt?: SegmentReceipt | null
}

export function acceptSegment(state: RouteState, input: AcceptSegmentInput): AcceptSegmentResult {
  const next = cloneState(state)
  const segment = next.segments.find((item) => item.no === input.segmentNo)
  if (!segment) {
    return { state, ok: false, message: `没有找到第${input.segmentNo}段` }
  }
  const team = input.team.trim()
  if (!team) {
    return { state, ok: false, message: '请选择现场班组后再接手' }
  }
  if (segment.owner) {
    const receipt = next.receipts.find((item) => item.receiptNo === segment.receiptNo) ?? null
    return {
      state,
      ok: true,
      duplicated: true,
      message: `${segment.name}已由${segment.owner}现场接手，回执 ${segment.receiptNo ?? '—'}，不重复派单。`,
      receipt,
    }
  }
  if (segment.no === 3 && next.eastNeedsReconfirm) {
    return { state, ok: false, message: '东谷本轮原申请范围变更，尚需重新确认后再接手。' }
  }
  const at = input.at ?? nowIso()
  const receiptNo = `XC-${ROUTE_CODE}-${pad2(segment.no)}-${team}`
  segment.owner = team
  segment.status = '已接手'
  segment.acceptedAt = at
  segment.receiptNo = receiptNo
  const receipt = ensureReceipt(next, {
    receiptNo,
    kind: '现场接手',
    routeName: next.routeName,
    orderNo: null,
    segmentNo: segment.no,
    segmentName: segment.name,
    team,
    at,
  })
  next.version += 1
  return {
    state: next,
    ok: true,
    duplicated: false,
    message: `${team}已接手${segment.name}，回执 ${receipt.receiptNo}。`,
    receipt,
  }
}

export type CompleteSegmentInput = {
  segmentNo: number
  at?: string
}

export function completeSegment(
  state: RouteState,
  input: CompleteSegmentInput,
): AcceptSegmentResult {
  const next = cloneState(state)
  const segment = next.segments.find((item) => item.no === input.segmentNo)
  if (!segment) {
    return { state, ok: false, message: `没有找到第${input.segmentNo}段` }
  }
  if (!segment.owner) {
    return { state, ok: false, message: `${segment.name}尚未有班组接手，不能登记办结。` }
  }
  const at = input.at ?? nowIso()
  segment.status = '已办'
  const receiptNo = `BJ-${ROUTE_CODE}-${pad2(segment.no)}-${segment.owner}`
  const receipt = ensureReceipt(next, {
    receiptNo,
    kind: '办结',
    routeName: next.routeName,
    orderNo: null,
    segmentNo: segment.no,
    segmentName: segment.name,
    team: segment.owner,
    at,
  })
  next.version += 1
  return {
    state: next,
    ok: true,
    message: `${segment.name}已登记办结，保留原编号 ${pad2(segment.no)}，回执 ${receipt.receiptNo}。`,
    receipt,
  }
}

export type ClaimOrderInput = {
  orderNo: string
  claimant: string
  at?: string
}

export type ClaimOrderResult = {
  state: RouteState
  ok: boolean
  duplicated?: boolean
  message: string
  claim?: SupplementClaim
}

function alreadyHandledReason(state: RouteState, segment: RouteSegmentState): string | null {
  if (segment.owner) {
    return `${segment.name}已由${segment.owner}现场接手（回执 ${segment.receiptNo ?? '—'}），归原已接手组，不重复派单`
  }
  const prior = state.receipts.find(
    (item) => item.segmentNo === segment.no && (item.kind === '领取派单' || item.kind === '办结'),
  )
  if (prior) {
    return `${segment.name}已有${prior.team}的${prior.kind}回执 ${prior.receiptNo}，不重复派单`
  }
  return null
}

export function claimSupplementOrder(state: RouteState, input: ClaimOrderInput): ClaimOrderResult {
  const next = cloneState(state)
  const order = next.orders.find((item) => item.orderNo === input.orderNo)
  if (!order) {
    return { state, ok: false, message: `没有找到补测受理单 ${input.orderNo}` }
  }
  const claimant = input.claimant.trim()
  if (!claimant) {
    return { state, ok: false, message: '请先选择领取方' }
  }
  // 同一张单、同一领取方重试：沿用原领取回执，不再生成任何新回执。
  const existing = order.claims.find((claim) => claim.claimant === claimant)
  if (existing) {
    return {
      state,
      ok: true,
      duplicated: true,
      claim: existing,
      message: `补测受理单 ${order.orderNo} 已由${claimant}领取，沿用领取回执 ${existing.claimNo}，未重复派单。`,
    }
  }
  const at = input.at ?? nowIso()
  const included: number[] = []
  const excluded: ClaimExclusion[] = []
  const reconfirm: number[] = []

  for (const original of order.originalSegments) {
    const segment = next.segments.find((item) => item.no === original.no)
    if (!segment) continue
    if (!next.scopeSegmentNos.includes(original.no)) {
      reconfirm.push(original.no)
      continue
    }
    if (original.no === 3 && next.eastNeedsReconfirm) {
      reconfirm.push(original.no)
      continue
    }
    const reason = alreadyHandledReason(next, segment)
    if (reason) {
      excluded.push({ no: original.no, name: original.name, reason })
      continue
    }
    included.push(original.no)
    segment.owner = claimant
    segment.status = '已接手'
    segment.acceptedAt = at
    const receiptNo = `JS-${order.orderNo}-${pad2(original.no)}`
    segment.receiptNo = receiptNo
    ensureReceipt(next, {
      receiptNo,
      kind: '领取派单',
      routeName: next.routeName,
      orderNo: order.orderNo,
      segmentNo: original.no,
      segmentName: original.name,
      team: claimant,
      at,
    })
  }

  const claim: SupplementClaim = {
    claimNo: `LQ-${order.orderNo}-${String(order.claims.length + 1).padStart(2, '0')}`,
    claimant,
    at,
    included,
    excluded,
    reconfirm,
  }
  order.claims.push(claim)
  next.version += 1

  const includedText = included.length
    ? included.map((no) => `${pad2(no)} ${segmentName(no)}`).join('、')
    : '无'
  const excludedText = excluded.length
    ? excluded.map((item) => `${pad2(item.no)} ${item.name}`).join('、')
    : '无'
  const reconfirmText = reconfirm.length
    ? reconfirm.map((no) => `${pad2(no)} ${segmentName(no)}`).join('、')
    : '无'
  return {
    state: next,
    ok: true,
    duplicated: false,
    claim,
    message:
      `已领取 ${order.orderNo}：回执 ${claim.claimNo}；纳入 ${includedText}；` +
      `未纳入 ${excludedText}；尚需重新确认 ${reconfirmText}。`,
  }
}

export type ChangeScopeInput = {
  at?: string
}

/** 本轮原申请范围变更：东谷暂不纳入，转成「尚需重新确认」。 */
export function changeRoundScope(state: RouteState, input: ChangeScopeInput = {}): RouteState {
  const next = cloneState(state)
  next.scopeVersion += 1
  next.scopeSegmentNos = next.scopeSegmentNos.filter((no) => no !== 3)
  next.eastNeedsReconfirm = true
  next.scopeChangedAt = input.at ?? nowIso()
  next.version += 1
  return next
}

/** 现场核对后重新确认东谷纳入本轮，恢复三段范围。 */
export function reconfirmEastScope(state: RouteState, input: ChangeScopeInput = {}): RouteState {
  const next = cloneState(state)
  next.scopeVersion += 1
  next.scopeSegmentNos = SEGMENT_DEFS.map((item) => item.no)
  next.eastNeedsReconfirm = false
  next.scopeChangedAt = input.at ?? nowIso()
  next.version += 1
  return next
}

export type OrderStatus = '待领取' | '办理中' | '已完成'

export function orderStatus(state: RouteState, order: SupplementOrder): OrderStatus {
  const allDone = order.originalSegments.every((original) => {
    const segment = state.segments.find((item) => item.no === original.no)
    return segment?.status === '已办'
  })
  if (allDone) return '已完成'
  if (order.claims.length > 0) return '办理中'
  return '待领取'
}

export type SegmentHandoff = {
  no: number
  name: string
  start: number
  end: number
  profileNo: string
  owner: string | null
  status: SegmentStatus
  receiptNo: string | null
  receipts: SegmentReceipt[]
}

/** 按原编号连续给出各段的实际归属与交接回执。 */
export function handoffForOrder(state: RouteState, order: SupplementOrder): SegmentHandoff[] {
  return [...order.originalSegments]
    .sort((a, b) => a.no - b.no)
    .map((original) => {
      const segment = state.segments.find((item) => item.no === original.no)
      return {
        no: original.no,
        name: original.name,
        start: original.start,
        end: original.end,
        profileNo: original.profileNo,
        owner: segment?.owner ?? null,
        status: segment?.status ?? '未接手',
        receiptNo: segment?.receiptNo ?? null,
        receipts: state.receipts
          .filter((item) => item.segmentNo === original.no)
          .sort((a, b) => a.at.localeCompare(b.at) || a.receiptNo.localeCompare(b.receiptNo)),
      }
    })
}

export type EastStatusCode = 'in_claim' | 'reconfirm' | 'owned' | 'unclaimed' | 'out_of_scope'

export type EastStatus = {
  code: EastStatusCode
  label: string
  claimNo?: string
  owner?: string
  receiptNo?: string
}

/** 恢复后的原页用这段说明东谷到底在不在当前领取结果里。 */
export function eastStatusForOrder(state: RouteState, order: SupplementOrder): EastStatus {
  if (!order.originalSegments.some((item) => item.no === 3)) {
    return { code: 'out_of_scope', label: '东谷：不在原申请范围，无需补测' }
  }
  const east = state.segments.find((item) => item.no === 3)
  if (state.eastNeedsReconfirm) {
    return {
      code: 'reconfirm',
      label: '东谷：本轮原申请范围变更，尚需重新确认后再纳入领取',
    }
  }
  const latestClaim = [...order.claims]
    .reverse()
    .find((claim) => claim.included.includes(3))
  if (latestClaim) {
    return {
      code: 'in_claim',
      label: `东谷：已在当前领取结果（领取回执 ${latestClaim.claimNo}）`,
      claimNo: latestClaim.claimNo,
    }
  }
  if (east?.owner) {
    return {
      code: 'owned',
      label: `东谷：不在当前领取结果（已由${east.owner}现场接手，回执 ${east.receiptNo ?? '—'}）`,
      owner: east.owner,
      receiptNo: east.receiptNo ?? undefined,
    }
  }
  return { code: 'unclaimed', label: '东谷：尚未领取，等待监测样地受理' }
}

export function eastStatus(state: RouteState): EastStatus {
  const east = state.segments.find((item) => item.no === 3)
  if (state.eastNeedsReconfirm) {
    return { code: 'reconfirm', label: '东谷：本轮原申请范围变更，尚需重新确认后再纳入领取' }
  }
  if (!east?.owner) {
    return { code: 'unclaimed', label: '东谷：尚未接手，可独立补测' }
  }
  return {
    code: 'owned',
    label: `东谷：已由${east.owner}现场接手（回执 ${east.receiptNo ?? '—'}）`,
    owner: east.owner,
    receiptNo: east.receiptNo ?? undefined,
  }
}

export function formatAt(at: string | null): string {
  if (!at) return '—'
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return at
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
