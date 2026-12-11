import {
  acceptSegment,
  claimSupplementOrder,
  cloneState,
  changeRoundScope,
  completeSegment,
  createInitialState,
  createSupplementOrder,
  dedupeReceipts,
  nowIso,
  reconfirmEastScope,
  ROUTE_ID,
  type RouteState,
  type SegmentReceipt,
  type SupplementClaim,
  type SupplementOrder,
} from './supplement'

/**
 * 补测受理的本地持久化。
 *
 * 图册（desk.html）和监测样地（/plot）是两个页面，甚至可能各开一个标签页，
 * 因此每次写入都重新从 localStorage 读取、在最短窗口内完成校验与落盘，
 * 交接回执则用确定性编号再做一次去重，重试或并发都不会多出第二份回执。
 */

const STORAGE_KEY = 'eco-monitor:supplement-routes'
const LOCK_KEY = 'eco-monitor:supplement-lock'
const CHANGE_EVENT = 'eco-monitor:supplement-changed'

type StorageLike = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const memory = new Map<string, string>()

function storage(): StorageLike | null {
  if (typeof window === 'undefined') return null
  try {
    if (!window.localStorage) return null
    const probe = '__eco_probe__'
    window.localStorage.setItem(probe, '1')
    window.localStorage.removeItem(probe)
    return window.localStorage
  } catch {
    return null
  }
}

function readRaw(): string | null {
  const store = storage()
  if (store) return store.getItem(STORAGE_KEY)
  return memory.get(STORAGE_KEY) ?? null
}

function writeRaw(value: string): void {
  const store = storage()
  if (store) {
    store.setItem(STORAGE_KEY, value)
    return
  }
  memory.set(STORAGE_KEY, value)
}

export function sanitizeState(input: RouteState): RouteState {
  const state: RouteState = {
    ...createInitialState(),
    ...input,
    receipts: Array.isArray(input.receipts) ? input.receipts : [],
    orders: Array.isArray(input.orders) ? input.orders : [],
  }
  state.receipts = dedupeReceipts(state.receipts.filter((item) => item && item.receiptNo)) as SegmentReceipt[]
  state.orders = state.orders.map((order) => ({
    ...order,
    originalSegments: Array.isArray(order.originalSegments) ? order.originalSegments : [],
    claims: (Array.isArray(order.claims) ? order.claims : []).map((claim) => ({
      ...claim,
      included: Array.isArray(claim.included) ? claim.included : [],
      excluded: Array.isArray(claim.excluded) ? claim.excluded : [],
      reconfirm: Array.isArray(claim.reconfirm) ? claim.reconfirm : [],
    })),
  })) as SupplementOrder[]
  if (state.routeId !== ROUTE_ID) {
    return createInitialState()
  }
  return state
}

export function readRouteState(): RouteState {
  const raw = readRaw()
  if (!raw) {
    return createInitialState()
  }
  try {
    return sanitizeState(JSON.parse(raw) as RouteState)
  } catch {
    return createInitialState()
  }
}

function notify(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT))
  }
}

function withLock<T>(task: () => T): T {
  const store = storage()
  if (!store) return task()
  const token = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  const deadline = Date.now() + 1500
  while (Date.now() < deadline) {
    let held = false
    try {
      const raw = store.getItem(LOCK_KEY)
      const current = raw ? (JSON.parse(raw) as { token: string; until: number }) : null
      if (!current || current.until < Date.now()) {
        store.setItem(LOCK_KEY, JSON.stringify({ token, until: Date.now() + 2000 }))
        const check = store.getItem(LOCK_KEY)
        held = check ? (JSON.parse(check) as { token: string }).token === token : false
      }
    } catch {
      held = false
    }
    if (held) {
      try {
        return task()
      } finally {
        try {
          const raw = store.getItem(LOCK_KEY)
          if (raw && (JSON.parse(raw) as { token: string }).token === token) {
            store.removeItem(LOCK_KEY)
          }
        } catch {
          /* 锁过期后自动失效 */
        }
      }
    }
  }
  // 极端情况下锁没拿到也继续写入：所有回执编号都是确定性的，读取时会去重。
  return task()
}

function commit<T>(
  mutator: (state: RouteState) => { state: RouteState; result: T },
): { result: T; state: RouteState } {
  return withLock(() => {
    const current = readRouteState()
    const { state, result } = mutator(current)
    const next = sanitizeState(cloneState(state))
    writeRaw(JSON.stringify(next))
    notify()
    return { result, state: next }
  })
}

function mutateState(mutator: (state: RouteState) => RouteState): RouteState {
  const { state } = commit((current) => ({ state: mutator(current), result: null }))
  return state
}

export function resetSupplement(): RouteState {
  return mutateState(() => createInitialState())
}

export type CreateOrderResult = { ok: boolean; order?: SupplementOrder; message: string }

export function createOrder(input: {
  reason: string
  source?: string
  createdBy?: string
  at?: string
}): CreateOrderResult {
  return commit((state) => {
    const { state: next, order } = createSupplementOrder(state, input)
    return { state: next, result: { ok: true, order, message: `已开具补测受理单 ${order.orderNo}` } }
  }).result
}

export type AcceptResult = {
  ok: boolean
  duplicated?: boolean
  message: string
  receipt?: SegmentReceipt | null
}

export function acceptSegmentAction(segmentNo: number, team: string, at?: string): AcceptResult {
  return commit((state) => {
    const outcome = acceptSegment(state, { segmentNo, team, at })
    return { state: outcome.state, result: outcome }
  }).result
}

export function completeSegmentAction(segmentNo: number, at?: string): AcceptResult {
  return commit((state) => {
    const outcome = completeSegment(state, { segmentNo, at })
    return { state: outcome.state, result: outcome }
  }).result
}

export type ClaimResult = {
  ok: boolean
  duplicated?: boolean
  message: string
  claim?: SupplementClaim
}

export function claimOrder(orderNo: string, claimant: string, at?: string): ClaimResult {
  return commit((state) => {
    const outcome = claimSupplementOrder(state, { orderNo, claimant, at })
    return { state: outcome.state, result: outcome }
  }).result
}

export function changeScope(at?: string): RouteState {
  return mutateState((state) => changeRoundScope(state, { at }))
}

export function reconfirmScope(at?: string): RouteState {
  return mutateState((state) => reconfirmEastScope(state, { at }))
}

export function subscribe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onLocal = () => listener()
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === STORAGE_KEY) listener()
  }
  window.addEventListener(CHANGE_EVENT, onLocal)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGE_EVENT, onLocal)
    window.removeEventListener('storage', onStorage)
  }
}

export function receiptCount(): number {
  return readRouteState().receipts.length
}

export function hasOrder(orderNo: string): boolean {
  return readRouteState().orders.some((order) => order.orderNo === orderNo)
}

export { nowIso }
export type { RouteState, SegmentReceipt, SupplementClaim, SupplementOrder }
