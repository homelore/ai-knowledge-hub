<template>
  <div class="py-12 md:py-16">
    <div class="max-w-7xl mx-auto px-6">
      <!-- 页面标题 -->
      <div class="mb-8">
        <span class="kicker mb-2">GitHub 动态</span>
        <h1 class="display text-3xl md:text-4xl text-text-primary mb-2">
          仓库动态
        </h1>
        <p class="text-text-muted">
          追踪 GitHub 上最热门的 AI 开源项目 · 按 star 数量筛选
        </p>
      </div>

      <!-- 筛选栏 -->
      <div class="card p-4 mb-8">
        <div class="flex flex-col md:flex-row md:items-center gap-4">
          <!-- 主题筛选 -->
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-text-muted text-sm whitespace-nowrap">主题</span>
            <button
              v-for="topic in allTopics"
              :key="topic.name"
              :class="[
                'chip border transition-colors',
                selectedTopics.includes(topic.name)
                  ? 'bg-accent-sienna/10 text-accent-sienna border-accent-sienna/40'
                  : 'bg-transparent text-text-secondary border-text-muted/25 hover:border-accent-sienna/40 hover:text-accent-sienna'
              ]"
              @click="toggleTopic(topic.name)"
            >
              {{ topic.display_name }}
            </button>
            <button
              v-if="selectedTopics.length > 0"
              class="chip border border-text-muted/25 text-text-muted hover:text-text-primary transition-colors"
              @click="selectedTopics = []"
            >
              清除
            </button>
          </div>

          <div class="md:ml-auto flex items-center gap-4">
            <!-- 排序 -->
            <select
              v-model="sortBy"
              class="bg-bg-card border border-text-muted/25 rounded-chip px-3 py-1.5 text-sm text-text-primary focus:outline-none focus:border-accent-sienna/50"
            >
              <option value="stars">Star 总数</option>
              <option value="weekly_gain">本周增长</option>
              <option value="updated">最近更新</option>
            </select>
          </div>
        </div>
      </div>

      <!-- 最近更新提示 -->
      <div v-if="lastFetch" class="flex items-center gap-2 mb-6 text-sm text-text-muted">
        <span class="w-2 h-2 rounded-full bg-accent-green"></span>
        最近更新：{{ formatDate(lastFetch.finished_at) }} · <span class="tnum">{{ lastFetch.new_count }}</span> 个新仓库
      </div>

      <!-- 结果计数 -->
      <div class="text-text-muted text-sm mb-4 tnum">
        共 {{ total }} 个仓库
      </div>

      <!-- 仓库网格 -->
      <div v-if="loading" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        <div v-for="i in 9" :key="i" class="card p-5 h-48 animate-pulse">
          <div class="h-5 bg-text-muted/15 rounded w-3/4 mb-4"></div>
          <div class="h-4 bg-text-muted/10 rounded w-full mb-2"></div>
          <div class="h-4 bg-text-muted/10 rounded w-5/6 mb-4"></div>
          <div class="h-6 bg-text-muted/10 rounded w-20"></div>
        </div>
      </div>

      <div v-else-if="repos.length === 0" class="text-center py-16">
        <div class="text-4xl mb-4">🔍</div>
        <p class="text-text-secondary">没有找到匹配的仓库</p>
      </div>

      <div v-else class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        <RepoCard v-for="repo in repos" :key="repo.id" :repo="repo" />
      </div>

      <!-- 加载更多 -->
      <div v-if="hasMore && !loading" class="text-center mt-10">
        <button @click="loadMore" class="btn-ghost">
          加载更多
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import RepoCard from '~/components/RepoCard.vue'

const { fetchRepos, fetchTopics, fetchLastFetchLog } = useApi()
const { formatDate } = useFormat()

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
    limit: 9,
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
const hasMore = computed(() => pagesLoaded.value * 9 < total.value)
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
      limit: 9,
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
