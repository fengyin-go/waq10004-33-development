<template>
  <section class="supplement" data-testid="supplement-claim">
    <header class="page-head" style="margin-top: 0">
      <div>
        <h2>补测受理</h2>
        <p class="page-desc">
          领取现场路线图册开具的同路线补测受理单。已由现场班组接手的区段仍归原组，不再重复派单。
        </p>
      </div>
      <div class="page-actions">
        <a class="btn" href="/desk.html" data-testid="goto-desk">打开现场路线图册</a>
      </div>
    </header>

    <p class="desk-hint" data-testid="claim-route-line">
      原路线：{{ state.routeName }} · 第 {{ state.scopeVersion }} 版范围 · 纳入区段
      {{ scopeText }}
    </p>

    <div class="claim-toolbar">
      <label class="claim-field">
        <span>领取方</span>
        <input v-model="claimant" data-testid="claimant" placeholder="输入领取班组或监测样地" />
      </label>
      <div class="claim-field">
        <span>本轮范围核对</span>
        <div class="claim-inline">
          <button class="btn ghost" type="button" data-testid="scope-change" @click="onScopeChange">
            东谷本轮范围变更
          </button>
          <button class="btn ghost" type="button" data-testid="scope-reconfirm" @click="onScopeReconfirm">
            重新确认东谷
          </button>
        </div>
      </div>
    </div>
    <p v-if="scopeMessage" class="claim-message" data-testid="scope-message">{{ scopeMessage }}</p>

    <p v-if="!state.orders.length" class="claim-empty" data-testid="claim-empty">
      本路线当前没有补测受理单，请在现场路线图册加载中断后开具补测受理单。
    </p>

    <article v-for="order in orderedOrders" :key="order.orderNo" class="claim-order" :data-order="order.orderNo">
      <div class="claim-order-head">
        <div>
          <strong>{{ order.orderNo }}</strong>
          <span class="claim-muted"> · {{ order.routeName }} · {{ statusOf(order) }}</span>
          <p class="claim-muted claim-order-meta">
            原因：{{ order.reason }} · 开具 {{ formatAt(order.createdAt) }} · 第 {{ order.scopeVersion }} 版范围
          </p>
        </div>
        <button
          class="btn primary"
          type="button"
          :data-testid="`claim-${order.orderNo}`"
          :disabled="claiming === order.orderNo"
          @click="onClaim(order.orderNo)"
        >
          {{ claiming === order.orderNo ? '领取中…' : '领取补测受理单' }}
        </button>
      </div>

      <p v-if="lastClaim.orderNo === order.orderNo" class="claim-message" :data-testid="`claim-message-${order.orderNo}`">
        {{ lastClaim.message }}
      </p>

      <p class="claim-muted" :data-testid="`east-${order.orderNo}`" :data-code="eastOf(order).code">
        {{ eastOf(order).label }}
      </p>

      <table class="data-table claim-table">
        <thead>
          <tr>
            <th>原编号</th>
            <th>区段</th>
            <th>范围</th>
            <th>剖面</th>
            <th>当前归属</th>
            <th>状态</th>
            <th>交接回执</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="segment in handoffOf(order)"
            :key="segment.no"
            :data-testid="`handoff-${order.orderNo}-${segment.no}`"
            :data-owner="segment.owner || ''"
            :data-receipt="segment.receiptNo || ''"
          >
            <td>{{ pad2(segment.no) }}</td>
            <td>{{ segment.name }}</td>
            <td>{{ segment.start }} 至 {{ segment.end }} 米</td>
            <td>{{ segment.profileNo }}</td>
            <td>{{ segment.owner || '未接手' }}</td>
            <td>{{ segment.status }}</td>
            <td class="claim-receipts">
              <span v-for="receipt in segment.receipts" :key="receipt.receiptNo" class="claim-chip">
                {{ receipt.kind }}：{{ receipt.receiptNo }}
              </span>
              <span v-if="!segment.receipts.length" class="claim-muted">尚无回执</span>
            </td>
            <td>
              <button
                v-if="segment.owner && segment.status !== '已办'"
                class="link"
                type="button"
                :data-testid="`complete-${order.orderNo}-${segment.no}`"
                @click="onComplete(order.orderNo, segment.no)"
              >
                登记办结
              </button>
              <span v-else class="claim-muted">—</span>
            </td>
          </tr>
        </tbody>
      </table>

      <p v-if="order.claims.length" class="claim-muted" :data-testid="`claims-${order.orderNo}`">
        领取记录：
        <span v-for="claim in order.claims" :key="claim.claimNo" class="claim-chip">
          {{ claim.claimNo }}（{{ claim.claimant }}）
        </span>
      </p>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import {
  changeScope,
  claimOrder,
  completeSegmentAction,
  readRouteState,
  reconfirmScope,
  subscribe,
} from '@/domain/supplement-store'
import {
  eastStatusForOrder,
  formatAt,
  handoffForOrder,
  orderStatus,
  pad2,
  segmentName,
  type RouteState,
  type SupplementOrder,
} from '@/domain/supplement'

const state = ref<RouteState>(readRouteState())
const claimant = ref('监测样地组')
const claiming = ref('')
const lastClaim = ref<{ orderNo: string; message: string }>({ orderNo: '', message: '' })
const scopeMessage = ref('')
let unsubscribe: (() => void) | null = null

const orderedOrders = computed(() => [...state.value.orders].reverse())

const scopeText = computed(() => {
  if (!state.value.scopeSegmentNos.length) return '无'
  return state.value.scopeSegmentNos
    .map((no) => `${pad2(no)} ${segmentName(no)}`)
    .join('、')
})

function refresh() {
  state.value = readRouteState()
}

function statusOf(order: SupplementOrder) {
  return orderStatus(state.value, order)
}

function handoffOf(order: SupplementOrder) {
  return handoffForOrder(state.value, order)
}

function eastOf(order: SupplementOrder) {
  return eastStatusForOrder(state.value, order)
}

async function onClaim(orderNo: string) {
  if (!claimant.value.trim()) {
    lastClaim.value = { orderNo, message: '请先填写领取方' }
    return
  }
  claiming.value = orderNo
  try {
    const result = claimOrder(orderNo, claimant.value.trim())
    lastClaim.value = { orderNo, message: result.message }
    refresh()
  } finally {
    claiming.value = ''
  }
}

function onComplete(orderNo: string, segmentNo: number) {
  const result = completeSegmentAction(segmentNo)
  lastClaim.value = { orderNo, message: result.message }
  refresh()
}

function onScopeChange() {
  changeScope()
  scopeMessage.value = '东谷已标记为本轮原申请范围变更，需重新确认后才纳入领取。'
  refresh()
}

function onScopeReconfirm() {
  reconfirmScope()
  scopeMessage.value = '东谷已重新确认纳入本轮范围，可按原编号继续补测。'
  refresh()
}

onMounted(() => {
  refresh()
  unsubscribe = subscribe(refresh)
})

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe()
})
</script>
