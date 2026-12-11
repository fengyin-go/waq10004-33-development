import { beforeEach, describe, expect, it } from 'vitest'

import { SEED_ROWS } from '@/data/seed'
import {
  acceptSegment,
  claimSupplementOrder,
  createInitialState,
  createSupplementOrder,
  dedupeReceipts,
  eastStatusForOrder,
  handoffForOrder,
  orderStatus,
  reconfirmEastScope,
  changeRoundScope,
  type RouteState,
} from '@/domain/supplement'
import {
  acceptSegmentAction,
  claimOrder,
  createOrder,
  readRouteState,
  resetSupplement,
  completeSegmentAction,
} from '@/domain/supplement-store'

function freshOrder(): { state: RouteState; orderNo: string } {
  const { state, order } = createSupplementOrder(createInitialState(), {
    reason: '沿线剖面加载中断，需补测',
    at: '2026-12-11T08:00:00.000Z',
  })
  return { state, orderNo: order.orderNo }
}

describe('路线补测领域规则', () => {
  it('原路线保留三段且编号稳定', () => {
    const state = createInitialState()
    expect(state.segments.map((s) => [s.no, s.name, s.profileNo])).toEqual([
      [1, '北坡', 'SOIL-0001'],
      [2, '山脊', 'SOIL-0002'],
      [3, '东谷', 'SOIL-0003'],
    ])
  })

  it('同班组重复现场接手不新增回执，也不换接手组', () => {
    const { state, orderNo } = freshOrder()
    const first = acceptSegment(state, { segmentNo: 1, team: '另一班', at: '2026-12-11T08:01:00.000Z' })
    expect(first.ok).toBe(true)
    expect(first.state.receipts).toHaveLength(1)

    const second = acceptSegment(first.state, { segmentNo: 1, team: '监测样地组', at: '2026-12-11T08:02:00.000Z' })
    expect(second.duplicated).toBe(true)
    expect(second.state.receipts).toHaveLength(1)
    expect(second.state.segments[0].owner).toBe('另一班')

    const claim = claimSupplementOrder(second.state, { orderNo, claimant: '监测样地组', at: '2026-12-11T08:03:00.000Z' })
    const north = claim.state.segments.find((s) => s.no === 1)!
    expect(north.owner).toBe('另一班')
    expect(claim.claim?.included).toEqual([2, 3])
    expect(claim.claim?.excluded.map((item) => item.no)).toEqual([1])
    // 北坡没有拿到领取派单回执
    expect(claim.state.receipts.filter((r) => r.kind === '领取派单' && r.segmentNo === 1)).toHaveLength(0)
  })

  it('领取后重试沿用原领取回执，回执总数不变', () => {
    const { state, orderNo } = freshOrder()
    const first = claimSupplementOrder(state, { orderNo, claimant: '监测样地组', at: '2026-12-11T08:03:00.000Z' })
    expect(first.ok).toBe(true)
    const firstReceipts = first.state.receipts.length
    const retry = claimSupplementOrder(first.state, { orderNo, claimant: '监测样地组', at: '2026-12-11T08:05:00.000Z' })
    expect(retry.duplicated).toBe(true)
    expect(retry.claim?.claimNo).toBe(first.claim?.claimNo)
    expect(retry.state.receipts).toHaveLength(firstReceipts)
    expect(dedupeReceipts([...retry.state.receipts, ...retry.state.receipts])).toHaveLength(firstReceipts)
  })

  it('原班仍可补测东谷，恢复页说明东谷是否在当前领取结果里', () => {
    let state = createInitialState()
    const created = createSupplementOrder(state, {
      reason: '剖面加载中断',
      at: '2026-12-11T08:00:00.000Z',
    })
    state = created.state
    const orderNo = created.order.orderNo

    const accepted = acceptSegment(state, { segmentNo: 1, team: '另一班', at: '2026-12-11T08:01:00.000Z' })
    state = accepted.state
    const claim = claimSupplementOrder(state, { orderNo, claimant: '监测样地组', at: '2026-12-11T08:03:00.000Z' })
    state = claim.state
    expect(claim.claim?.included).toEqual([2, 3])

    const east = eastStatusForOrder(state, state.orders[0])
    expect(east.code).toBe('in_claim')
    expect(east.claimNo).toBe(claim.claim?.claimNo)

    state = changeRoundScope(state, { at: '2026-12-11T08:06:00.000Z' })
    const changed = eastStatusForOrder(state, state.orders[0])
    expect(changed.code).toBe('reconfirm')

    // 东谷已被本组接手，原申请范围变更只影响后续新领取，不收回已接手的段。
    const stillOwned = acceptSegment(state, { segmentNo: 3, team: '原班', at: '2026-12-11T08:07:00.000Z' })
    expect(stillOwned.duplicated).toBe(true)
    expect(stillOwned.state.segments.find((s) => s.no === 3)?.owner).toBe('监测样地组')

    state = reconfirmEastScope(state, { at: '2026-12-11T08:08:00.000Z' })
    const reconfirmed = eastStatusForOrder(state, state.orders[0])
    // 东谷之前已在领取结果里且仍由本组接手，重新确认后恢复为「在领取结果」。
    expect(reconfirmed.code).toBe('in_claim')
  })

  it('原申请范围连续可查，旧已办段保留原编号', () => {
    let state = createInitialState()
    const a = createSupplementOrder(state, { reason: '第一次中断', at: '2026-12-11T08:00:00.000Z' })
    state = a.state
    state = acceptSegment(state, { segmentNo: 1, team: '另一班', at: '2026-12-11T08:01:00.000Z' }).state
    state = acceptSegment(state, { segmentNo: 2, team: '山脊班', at: '2026-12-11T08:01:10.000Z' }).state
    state = acceptSegment(state, { segmentNo: 3, team: '谷地班', at: '2026-12-11T08:01:20.000Z' }).state

    const handoff = handoffForOrder(state, state.orders[0])
    expect(handoff.map((item) => item.no)).toEqual([1, 2, 3])
    expect(handoff.map((item) => item.name)).toEqual(['北坡', '山脊', '东谷'])
    expect(handoff.every((item) => item.owner)).toBe(true)
    expect(handoff[0].receiptNo).toBe('XC-BL-01-另一班')
    expect(handoff[2].receiptNo).toBe('XC-BL-03-谷地班')
  })

  it('同一路线两次在途办理时，北坡只归第一次接手的班组', () => {
    let state = createInitialState()
    const first = createSupplementOrder(state, { reason: '第一次中断', at: '2026-12-11T08:00:00.000Z' })
    state = first.state
    state = acceptSegment(state, { segmentNo: 1, team: '原班', at: '2026-12-11T08:01:00.000Z' }).state

    const second = createSupplementOrder(state, { reason: '第二次中断', at: '2026-12-11T08:02:00.000Z' })
    state = second.state
    state = acceptSegment(state, { segmentNo: 1, team: '另一班', at: '2026-12-11T08:03:00.000Z' }).state
    expect(state.segments[0].owner).toBe('原班')
    expect(state.receipts.filter((r) => r.segmentNo === 1)).toHaveLength(1)

    const claim = claimSupplementOrder(state, {
      orderNo: second.order.orderNo,
      claimant: '监测样地组',
      at: '2026-12-11T08:04:00.000Z',
    })
    expect(claim.claim?.included).toEqual([2, 3])
    expect(claim.claim?.excluded.map((item) => item.no)).toEqual([1])
    expect(claim.state.segments[0].owner).toBe('原班')
  })
})

describe('补测受理落盘', () => {
  beforeEach(() => {
    resetSupplement()
  })

  it('开具、领取、重试三步只留一份派单回执', () => {
    const created = createOrder({ reason: '沿线剖面加载中断', createdBy: '另一班' })
    expect(created.ok).toBe(true)
    const orderNo = created.order!.orderNo

    const first = claimOrder(orderNo, '监测样地组')
    expect(first.ok).toBe(true)
    const afterFirst = readRouteState()
    expect(afterFirst.receipts.filter((r) => r.kind === '领取派单')).toHaveLength(3)

    const retry = claimOrder(orderNo, '监测样地组')
    expect(retry.duplicated).toBe(true)
    const afterRetry = readRouteState()
    expect(afterRetry.receipts.filter((r) => r.kind === '领取派单')).toHaveLength(3)
    expect(afterRetry.orders[0].claims).toHaveLength(1)
  })

  it('并发的现场接手与领取只会产生一份旧任务回执', () => {
    const created = createOrder({ reason: '沿线剖面加载中断', createdBy: '另一班' })
    const orderNo = created.order!.orderNo
    acceptSegmentAction(1, '另一班')
    const claim = claimOrder(orderNo, '监测样地组')
    expect(claim.ok).toBe(true)
    const state = readRouteState()
    const northReceipts = state.receipts.filter((r) => r.segmentNo === 1)
    expect(northReceipts).toHaveLength(1)
    expect(northReceipts[0].kind).toBe('现场接手')
    expect(state.segments[0].owner).toBe('另一班')
    expect(orderStatus(state, state.orders[0])).toBe('办理中')
    expect(SEED_ROWS.soil).toHaveLength(3)
  })
})
