<template>
  <div class="max-w-[1240px] mx-auto px-6 md:px-8 pt-8 pb-12">
    <!-- 标题 -->
    <div class="flex flex-wrap items-baseline justify-between gap-3 mb-6">
      <div>
        <h1 class="display text-[28px] md:text-[32px] text-text-primary">仓库</h1>
        <p class="text-[13px] text-text-secondary mt-1">收录 GitHub 上的 AI 开源项目，按 star 与更新时间筛选</p>
      </div>
      <div class="font-mono text-[12px] text-text-muted tnum">
        共 {{ total }} 个<template v-if="lastFetch"> · 最近同步 {{ formatDate(lastFetch.finished_at) }}</template>
      </div>
    </div>

    <!-- 筛选工具条 -->
    <div class="flex flex-wrap items-center gap-x-4 gap-y-3 pb-4 mb-4 border-b hairline">
      <div class="flex items-center gap-1.5 flex-wrap">
        <span class="text-[12px] text-text-muted mr-1">主题</span>
        <button
          v-for="topic in allTopics"
          :key="topic.name"
          class="px-2.5 py-1 text-[12px] rounded-chip border transition-colors"
          :class="selectedTopics.includes(topic.name)
            ? 'bg-accent-soft text-accent border-accent/40'
            : 'bg-white text-text-secondary border-line hover:border-[#c9d0d6] hover:text-text-primary'"
          @click="toggleTopic(topic.name)"
        >
          {{ topic.display_name }}
        </button>
        <button
          v-if="selectedTopics.length > 0"
          class="px-2 py-1 text-[12px] text-text-muted hover:text-text-primary"
          @click="selectedTopics = []"
        >
          清除
        </button>
      </div>

      <div class="ml-auto flex items-center gap-3">
        <label class="text-[12px] text-text-muted" for="sort">排序</label>
        <select
          id="sort"
          v-model="sortBy"
          class="bg-white border border-line rounded-chip px-2.5 py-1.5 text-[12.5px] text-text-primary focus:outline-none focus:border-accent/50"
        >
          <option value="stars">Star 总数</option>
          <option value="weekly_gain">本周增长</option>
          <option value="updated">最近更新</option>
        </select>
      </div>
    </div>

    <p class="text-[11.5px] text-text-muted mb-4">
      本周增长口径尚未按周差分，当前与 star 总数一致；后端补齐后自动生效。
    </p>

    <!-- 列表 -->
    <div class="card overflow-hidden">
      <div class="hidden sm:grid grid-cols-[minmax(0,1fr)_120px_84px_72px] gap-3 px-4 py-2.5 border-b hairline text-[11.5px] text-text-muted">
        <span>仓库</span>
        <span>语言</span>
        <span class="text-right">star</span>
        <span class="text-right">fork</span>
      </div>

      <div v-if="loading" class="divide-y divide-line-soft">
        <div v-for="i in 8" :key="i" class="px-4 py-4 animate-pulse">
          <div class="h-3.5 bg-line rounded w-1/3 mb-2"></div>
          <div class="h-3 bg-line-soft rounded w-2/3"></div>
        </div>
      </div>

      <div v-else-if="repos.length === 0" class="px-4 py-12 text-center">
        <p class="text-[13px] text-text-secondary mb-2">没有匹配的仓库</p>
        <button v-if="selectedTopics.length" class="text-[12.5px] text-accent" @click="selectedTopics = []">
          清除主题筛选
        </button>
      </div>

      <ul v-else class="divide-y divide-line-soft">
        <li
          v-for="repo in repos"
          :key="repo.id"
          class="grid grid-cols-[minmax(0,1fr)_72px] sm:grid-cols-[minmax(0,1fr)_120px_84px_72px] gap-3 px-4 py-3.5 items-start"
        >
          <div class="min-w-0">
            <NuxtLink :to="`/repos/${repo.id}`" class="text-[13.5px] font-semibold text-text-primary hover:text-accent">
              {{ repo.full_name }}
            </NuxtLink>
            <p class="text-[12px] text-text-muted leading-snug mt-0.5 line-clamp-2">{{ repo.description }}</p>
          </div>

          <span class="hidden sm:block text-[12px] text-text-secondary">{{ repo.language || '—' }}</span>

          <span class="text-right font-mono text-[12.5px] text-text-primary tnum">{{ formatNumber(repo.stars) }}</span>

          <span class="hidden sm:block text-right font-mono text-[12px] text-text-muted tnum">{{ formatNumber(repo.forks) }}</span>
        </li>
      </ul>
    </div>

    <!-- 加载更多 -->
    <div v-if="hasMore && !loading" class="mt-5">
      <button class="btn-ghost" :disabled="loadingMore" @click="loadMore">
        {{ loadingMore ? '加载中…' : '加载更多' }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
const { fetchRepos, fetchTopics, fetchLastFetchLog } = useApi()
const { formatDate, formatNumber } = useFormat()

const sortBy = ref<'stars' | 'weekly_gain' | 'updated'>('weekly_gain')
const selectedTopics = ref<string[]>([])

// 主题列表与最近更新日志：服务端预取
const { data: meta } = await useAsyncData('repos-meta', async () => {
  const [topicsResult, fetchLogResult] = await Promise.all([
    fetchTopics(),
    fetchLastFetchLog()
  ])
  return { topics: topicsResult, lastFetch: fetchLogResult }
})

const allTopics = computed(() => meta.value?.topics ?? [])
const lastFetch = computed(() => meta.value?.lastFetch ?? null)

// 列表第一页：筛选条件变化时重新请求
const { data: firstPage, pending } = await useAsyncData(
  () => `repos-list-${sortBy.value}-${selectedTopics.value[0] || 'all'}`,
  () => fetchRepos({
    page: 1,
    limit: 12,
    sort: sortBy.value,
    topic: selectedTopics.value[0] || undefined
  })
)

// 加载更多追加的数据（仅客户端交互使用）
const extraRepos = ref<any[]>([])
const pagesLoaded = ref(1)
const loadingMore = ref(false)

const repos = computed(() => [...(firstPage.value?.items ?? []), ...extraRepos.value])
const total = computed(() => firstPage.value?.total ?? 0)
const hasMore = computed(() => pagesLoaded.value * 12 < total.value)
const loading = computed(() => pending.value)

// 筛选条件变化 → 重置分页
watch([sortBy, selectedTopics], () => {
  extraRepos.value = []
  pagesLoaded.value = 1
})

const loadMore = async () => {
  if (loadingMore.value) return
  loadingMore.value = true
  try {
    const next = pagesLoaded.value + 1
    const result = await fetchRepos({
      page: next,
      limit: 12,
      sort: sortBy.value,
      topic: selectedTopics.value[0] || undefined
    })
    extraRepos.value = [...extraRepos.value, ...result.items]
    pagesLoaded.value = next
  } finally {
    loadingMore.value = false
  }
}

// 单选模式，简化实现
const toggleTopic = (name: string) => {
  selectedTopics.value = selectedTopics.value.includes(name) ? [] : [name]
}
</script>

<style scoped>
.line-clamp-2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
