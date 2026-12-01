<template>
  <div>
    <div class="max-w-[1240px] mx-auto px-6 md:px-8">
      <!-- Hero：本周冠军 -->
      <section class="grid lg:grid-cols-[minmax(0,1fr)_392px] gap-8 lg:gap-11 pt-8 md:pt-10 pb-7 items-start">
        <div class="min-w-0">
          <p class="text-[12px] text-text-secondary mb-3.5">
            star 榜第 1
            <span class="text-accent font-semibold ml-1.5">· 收录 {{ stats.total_repos }} 个仓库</span>
          </p>

          <h1 class="display uppercase text-[42px] sm:text-[54px] lg:text-[64px] text-text-primary break-words mb-3">
            {{ heroName }}
          </h1>

          <p v-if="heroMeta" class="text-[13px] text-text-muted mb-4">{{ heroMeta }}</p>

          <p class="text-[15px] leading-relaxed text-text-secondary max-w-[420px] mb-6">
            收录 GitHub 上值得动手的 AI 开源项目，每个仓库配一篇从零讲起的文章；数据每周同步一次。
          </p>

          <div class="flex items-center gap-5 flex-wrap">
            <NuxtLink to="/repos" class="btn-primary">查看增长榜</NuxtLink>
            <NuxtLink to="/articles/llm-explained" class="text-[13.5px] text-text-secondary border-b border-[#cfd6dd] pb-px hover:text-text-primary hover:border-text-primary">
              从 LLM 入门读起
            </NuxtLink>
          </div>
        </div>

        <!-- 榜单第一的数字 -->
        <div class="card p-5 md:p-6">
          <div class="font-mono text-[52px] sm:text-[64px] leading-none tracking-[-0.04em] text-text-primary tnum">
            {{ heroStars }}
          </div>
          <p class="text-[12.5px] text-text-muted mt-2 mb-4">star 总计</p>

          <div class="flex justify-between py-2.5 border-t border-line-soft text-[12.5px] text-text-secondary">
            <span>fork 数</span>
            <b class="text-text-primary font-semibold tnum">{{ heroForks }}</b>
          </div>
          <div class="flex justify-between py-2.5 border-t border-line-soft text-[12.5px] text-text-secondary">
            <span>语言</span>
            <b class="text-text-primary font-semibold">{{ heroRepo?.language || '—' }}</b>
          </div>
          <div class="flex justify-between py-2.5 border-t border-line-soft text-[12.5px] text-text-secondary">
            <span>许可</span>
            <b class="text-text-primary font-semibold">{{ heroRepo?.license || '—' }}</b>
          </div>
        </div>
      </section>

      <!-- KPI -->
      <section class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <div v-for="kpi in kpis" :key="kpi.label" class="card px-4 py-3.5">
          <div class="text-[12px] text-text-muted mb-1">{{ kpi.label }}</div>
          <div class="text-[24px] font-bold tracking-[-0.02em] leading-tight tnum">{{ kpi.value }}</div>
          <div class="text-[12px] text-text-secondary mt-1">
            <span v-if="kpi.accent" class="text-accent font-semibold">{{ kpi.accent }}</span>
            {{ kpi.note }}
          </div>
        </div>
      </section>

      <!-- 推荐入口 -->
      <NuxtLink
        to="/recommend"
        class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 md:px-5 py-3.5 mb-4 rounded-card border border-[#d5e0f7] bg-[#f2f6fd] hover:border-[#b9cbef] transition-colors group"
      >
        <div class="min-w-0">
          <p class="text-[13.5px] font-semibold text-text-primary">
            新手不知道从哪个项目开始？
          </p>
          <p class="text-[12px] text-text-secondary mt-0.5">
            回答三个问题，按方向、水平和偏好排序，并给出每个项目的第一步。
          </p>
        </div>
        <span class="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-btn bg-accent text-white text-[12.5px] font-medium group-hover:bg-[#1b46b0]">
          帮我选项目
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M5 12h14M13 6l6 6-6 6"/>
          </svg>
        </span>
      </NuxtLink>

      <div class="grid lg:grid-cols-[minmax(0,1fr)_316px] gap-4 items-start pb-12">
        <!-- 本周增长榜 -->
        <div class="card p-4 md:p-[18px]">
          <div class="flex items-baseline justify-between mb-3">
            <h2 class="text-[14px] font-bold text-text-primary">star 榜</h2>
            <span class="text-[12px] text-text-muted">按 star 数排序</span>
          </div>

          <div v-if="loading" class="py-6 text-[13px] text-text-muted">加载中…</div>

          <ul v-else class="divide-y divide-line-soft">
            <li
              v-for="(repo, i) in topRepos"
              :key="repo.id"
              class="grid grid-cols-[28px_minmax(0,1fr)_104px_64px] sm:grid-cols-[30px_minmax(0,1fr)_minmax(0,1fr)_76px_64px] items-center gap-3 py-3"
            >
              <span class="font-mono text-[11.5px] text-text-muted">{{ String(i + 1).padStart(2, '0') }}</span>

              <NuxtLink :to="`/repos/${repo.id}`" class="min-w-0">
                <div class="text-[13.5px] font-semibold text-text-primary truncate">{{ repo.full_name }}</div>
                <div class="text-[11.5px] text-text-muted truncate">{{ repo.language || '未知语言' }}</div>
              </NuxtLink>

              <div class="hidden sm:flex items-center">
                <div class="h-1.5 w-full bg-line-soft rounded-full overflow-hidden">
                  <div
                    class="h-full rounded-full"
                    :class="i === 0 ? 'bg-accent' : 'bg-[#b7c0c9]'"
                    :style="{ width: barWidth(repo.stars) }"
                  ></div>
                </div>
              </div>

              <span class="text-right font-mono text-[12.5px] font-medium text-text-primary tnum">
                {{ formatNumber(repo.stars) }}
              </span>
              <span class="text-right font-mono text-[12px] text-text-muted tnum">
                {{ formatNumber(repo.forks) }}
              </span>
            </li>
          </ul>

          <div v-if="!loading && !topRepos.length" class="py-6 text-[13px] text-text-muted">
            暂无仓库数据
          </div>

          <div class="pt-3 mt-1 border-t border-line-soft">
            <NuxtLink to="/repos" class="text-[12.5px] text-text-secondary hover:text-text-primary">
              查看全部仓库
            </NuxtLink>
          </div>
        </div>

        <!-- 右栏 -->
        <div class="space-y-4">
          <div class="card p-4 md:p-[18px]">
            <div class="flex items-baseline justify-between mb-2">
              <h2 class="text-[14px] font-bold text-text-primary">最新文章</h2>
              <span class="text-[12px] text-text-muted">入门</span>
            </div>

            <div v-if="loading" class="py-4 text-[13px] text-text-muted">加载中…</div>

            <ul v-else class="divide-y divide-line-soft">
              <li v-for="article in beginnerArticles" :key="article.id" class="py-2.5">
                <NuxtLink :to="`/articles/${article.slug}`" class="block group">
                  <div class="text-[13px] leading-snug font-medium text-text-primary group-hover:text-accent">
                    {{ article.title }}
                  </div>
                  <div class="font-mono text-[11.5px] text-text-muted mt-1">
                    {{ article.read_time }} min · {{ article.tags?.[0] || 'ai' }}
                  </div>
                </NuxtLink>
              </li>
            </ul>
          </div>

          <div class="card p-4 md:p-[18px]">
            <div class="flex items-baseline justify-between mb-2">
              <h2 class="text-[14px] font-bold text-text-primary">主题分布</h2>
              <span class="font-mono text-[12px] text-text-muted">{{ topics.length }} 类</span>
            </div>
            <ul class="divide-y divide-line-soft">
              <li v-for="topic in topics" :key="topic.name" class="flex justify-between py-2 text-[13px]">
                <NuxtLink :to="`/topics/${topic.name}`" class="text-text-secondary hover:text-text-primary">
                  {{ topic.display_name }}
                </NuxtLink>
                <span class="font-mono text-[12px] text-text-muted tnum">{{ topic.repo_count }}</span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
const { fetchRepos, fetchTopics, fetchArticles, fetchStats } = useApi()
const { formatNumber } = useFormat()

// 服务端预取：SSR 输出的 HTML 直接带数据，SEO 可抓取
const { data, pending } = await useAsyncData('home-overview', async () => {
  const [reposResult, topicsResult, articlesResult, statsResult] = await Promise.all([
    fetchRepos({ sort: 'weekly_gain', limit: 5 }),
    fetchTopics(),
    fetchArticles({ difficulty: 'beginner', limit: 5 }),
    fetchStats()
  ])
  return {
    topRepos: reposResult.items,
    topics: topicsResult,
    beginnerArticles: articlesResult,
    stats: statsResult
  }
})

const loading = computed(() => pending.value)
const topRepos = computed(() => data.value?.topRepos ?? [])
const topics = computed(() => data.value?.topics ?? [])
const beginnerArticles = computed(() => data.value?.beginnerArticles ?? [])
const stats = computed(() => data.value?.stats ?? {
  total_repos: 0,
  total_articles: 0,
  total_topics: 0,
  weekly_new_repos: 0
})

const heroRepo = computed(() => topRepos.value[0])

const heroName = computed(() => heroRepo.value?.name || 'AI 知识库')
const heroMeta = computed(() => {
  const repo = heroRepo.value
  if (!repo) return ''
  const owner = repo.full_name?.split('/')[0] || ''
  return [owner, repo.language, repo.license].filter(Boolean).join(' · ')
})
const heroGain = computed(() => formatNumber(heroRepo.value?.weekly_star_gain ?? 0))
const heroStars = computed(() => formatNumber(heroRepo.value?.stars ?? 0))
const heroForks = computed(() => formatNumber(heroRepo.value?.forks ?? 0))

const lastSync = computed(() => {
  const t = data.value?.stats?.last_fetch_time
  if (!t) return '—'
  return String(t).slice(0, 10)
})

const maxStars = computed(() => Math.max(...topRepos.value.map(r => r.stars || 0), 1))
const barWidth = (value: number) => `${Math.max((value / maxStars.value) * 100, 3)}%`

const kpis = computed(() => [
  { label: '追踪仓库', value: stats.value.total_repos, accent: '', note: '来自 GitHub API' },
  { label: '收录文章', value: stats.value.total_articles, accent: '', note: '全部已发布' },
  { label: 'AI 主题', value: stats.value.total_topics, accent: '', note: '按领域归档' },
  { label: '最近同步', value: lastSync.value, accent: '', note: '上次拉取日期' }
])
</script>
