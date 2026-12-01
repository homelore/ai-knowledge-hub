<template>
  <div class="max-w-[1240px] mx-auto px-6 md:px-8 pt-6 pb-14">
    <NuxtLink to="/repos" class="inline-flex items-center gap-1.5 text-[12.5px] text-text-muted hover:text-text-primary transition-colors mb-6">
      <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M15 19l-7-7 7-7"/>
      </svg>
      仓库
    </NuxtLink>

    <div v-if="loading" class="animate-pulse">
      <div class="h-8 bg-line rounded w-1/3 mb-4"></div>
      <div class="h-4 bg-line-soft rounded w-2/3 mb-6"></div>
      <div class="h-24 bg-line-soft rounded-card"></div>
    </div>

    <template v-else-if="repo">
      <!-- 头部 -->
      <div class="flex flex-col md:flex-row md:items-start md:justify-between gap-4 mb-5">
        <div class="min-w-0">
          <p class="font-mono text-[11.5px] text-text-muted mb-2">{{ owner }}</p>
          <h1 class="display text-[26px] md:text-[32px] text-text-primary break-all leading-tight">
            {{ repo.full_name }}
          </h1>
        </div>
        <a :href="repo.url" target="_blank" rel="noopener" class="btn-ghost shrink-0">
          <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
            <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"/>
          </svg>
          在 GitHub 查看
        </a>
      </div>

      <p class="text-[15px] leading-relaxed text-text-secondary max-w-[760px] mb-4">{{ repo.description }}</p>

      <div v-if="repo.topics?.length" class="flex flex-wrap gap-2 mb-6">
        <span
          v-for="topic in repo.topics"
          :key="topic"
          class="text-[11.5px] text-text-muted border border-line rounded-chip px-1.5 py-0.5"
        >
          {{ topicName(topic) }}
        </span>
      </div>

      <!-- 指标 -->
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div class="card px-4 py-3.5">
          <div class="text-[12px] text-text-muted mb-1">star</div>
          <div class="text-[24px] font-bold tracking-[-0.02em] leading-tight tnum">{{ formatNumber(repo.stars) }}</div>
        </div>
        <div class="card px-4 py-3.5">
          <div class="text-[12px] text-text-muted mb-1">fork</div>
          <div class="text-[24px] font-bold tracking-[-0.02em] leading-tight tnum">{{ formatNumber(repo.forks) }}</div>
        </div>
        <div class="card px-4 py-3.5">
          <div class="text-[12px] text-text-muted mb-1">语言</div>
          <div class="text-[24px] font-bold tracking-[-0.02em] leading-tight">{{ repo.language || '—' }}</div>
        </div>
        <div class="card px-4 py-3.5">
          <div class="text-[12px] text-text-muted mb-1">许可</div>
          <div class="text-[16px] font-semibold leading-tight mt-1.5 truncate">{{ repo.license || '—' }}</div>
        </div>
      </div>

      <!-- Star 趋势：至少两个周度快照才画线 -->
      <div v-if="starHistory.length > 1" class="card p-5 md:p-[18px] mb-4">
        <div class="flex items-baseline justify-between mb-3">
          <h2 class="text-[14px] font-bold text-text-primary">star 走势</h2>
          <span class="font-mono text-[11.5px] text-text-muted tnum">近 {{ starHistory.length }} 周</span>
        </div>

        <div class="relative">
          <svg class="w-full h-[180px]" viewBox="0 0 600 160" preserveAspectRatio="none">
            <line x1="0" y1="40" x2="600" y2="40" stroke="#f0f2f4"/>
            <line x1="0" y1="80" x2="600" y2="80" stroke="#f0f2f4"/>
            <line x1="0" y1="120" x2="600" y2="120" stroke="#f0f2f4"/>
            <path :d="areaPath" fill="rgba(37,87,214,0.06)" stroke="none"/>
            <path :d="linePath" fill="none" stroke="#15181c" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
            <circle
              v-if="chartPoints.length"
              :cx="chartPoints[chartPoints.length - 1].x"
              :cy="chartPoints[chartPoints.length - 1].y"
              r="3.2"
              fill="#2557d6"
            />
          </svg>

          <div class="flex justify-between font-mono text-[10.5px] text-text-muted mt-1.5 tnum">
            <span v-for="item in starHistory" :key="item.week">
              {{ item.week.replace(/^\d{4}-W/, 'W') }}
            </span>
          </div>
        </div>
      </div>

      <!-- 只有一个快照时不画图，直接说明 -->
      <div v-else-if="starHistory.length === 1" class="card px-4 py-3 mb-4">
        <p class="text-[12px] text-text-muted">
          star 走势暂不可用：目前只有 {{ starHistory[0].week }} 一个周度快照（{{ formatNumber(starHistory[0].stars) }}），趋势图需要至少 2 个点。
        </p>
      </div>

      <div class="card p-5 md:p-[18px]">
        <h2 class="text-[14px] font-bold text-text-primary mb-3">最近版本发布</h2>

        <div v-if="releasesLoading" class="space-y-3 py-2">
          <div v-for="i in 3" :key="i" class="animate-pulse">
            <div class="h-3.5 bg-line rounded w-28 mb-2"></div>
            <div class="h-3 bg-line-soft rounded w-full mb-1.5"></div>
            <div class="h-3 bg-line-soft rounded w-4/5"></div>
          </div>
        </div>

        <p v-else-if="releases.length === 0" class="text-[13px] text-text-muted py-6">
          暂无 Release 数据
        </p>

        <ul v-else class="divide-y divide-line-soft">
          <li v-for="release in releases" :key="release.id" class="py-3.5">
            <div class="flex flex-wrap items-center gap-2.5 mb-1.5">
              <span class="font-mono text-[11.5px] text-text-secondary border border-line rounded-chip px-1.5 py-0.5">
                {{ release.tag_name }}
              </span>
              <span class="font-mono text-[11.5px] text-text-muted">{{ formatDate(release.published_at) }}</span>
            </div>
            <h3 class="text-[14px] font-semibold text-text-primary mb-1">{{ release.release_name }}</h3>
            <p class="text-[13px] text-text-secondary leading-relaxed whitespace-pre-line line-clamp-3">
              {{ cleanBody(release.body) }}
            </p>
          </li>
        </ul>
      </div>
    </template>

    <div v-else class="py-16">
      <p class="text-[13px] text-text-secondary mb-3">仓库不存在</p>
      <NuxtLink to="/repos" class="text-[13px] text-accent">返回仓库列表</NuxtLink>
    </div>
  </div>
</template>

<script setup lang="ts">
const { fetchRepo, fetchRepoReleases, fetchRepoStarHistory } = useApi()
const { formatNumber, formatDate } = useFormat()

const route = useRoute()
const repoId = computed(() => Number(route.params.id))

// 服务端预取：仓库详情 + Release + Star 历史
const { data, pending } = await useAsyncData(
  () => `repo-detail-${repoId.value}`,
  async () => {
    const [repoData, releasesData, historyData] = await Promise.all([
      fetchRepo(repoId.value),
      fetchRepoReleases(repoId.value),
      fetchRepoStarHistory(repoId.value)
    ])
    return { repo: repoData, releases: releasesData, starHistory: historyData }
  }
)

const loading = computed(() => pending.value)
const releasesLoading = computed(() => pending.value)

const repo = computed(() => data.value?.repo ?? null)
const releases = computed(() => data.value?.releases ?? [])
const starHistory = computed(() => data.value?.starHistory ?? [])

const owner = computed(() => repo.value?.full_name?.split('/')[0] || '')

const topicNames: Record<string, string> = {
  llm: 'LLM',
  rag: 'RAG',
  agent: 'Agent',
  transformer: 'Transformer',
  diffusion: 'Diffusion',
  mlops: 'MLOps'
}

const topicName = (name: string) => topicNames[name] || name

// Release 正文是原始 Markdown，列表里去掉标题井号与多余空行再展示
const cleanBody = (body?: string) => {
  if (!body) return ''
  return body
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\r/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

// 计算图表坐标点
const chartPoints = computed(() => {
  if (starHistory.value.length === 0) return []
  const data = starHistory.value
  const minStar = Math.min(...data.map(d => d.stars))
  const maxStar = Math.max(...data.map(d => d.stars))
  const range = maxStar - minStar || 1
  const width = 600
  const height = 140
  const padding = 10

  return data.map((d, i) => ({
    x: (i / (data.length - 1)) * width,
    y: height - padding - ((d.stars - minStar) / range) * (height - padding * 2)
  }))
})

const linePath = computed(() => {
  if (chartPoints.value.length === 0) return ''
  return chartPoints.value.map((p, i) => {
    return `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`
  }).join(' ')
})

const areaPath = computed(() => {
  if (!chartPoints.value.length) return ''
  const points = chartPoints.value
  const lastX = points[points.length - 1].x
  return `${linePath.value} L ${lastX} 150 L 0 150 Z`
})
</script>

<style scoped>
.line-clamp-3 {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
