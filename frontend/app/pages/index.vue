<template>
  <div>
    <!-- Hero Section -->
    <section class="relative overflow-hidden py-20 md:py-28">
      <div class="absolute inset-0 bg-gradient-hero pointer-events-none"></div>

      <div class="max-w-7xl mx-auto px-6 relative">
        <div class="max-w-3xl mx-auto text-center reveal">
          <span class="kicker mb-6">
            每周更新 · 追踪 AI 前沿
          </span>

          <h1 class="display text-4xl md:text-6xl text-text-primary mb-6 leading-[1.05]">
            探索人工智能
            <br />
            <span class="text-accent-sienna">的无限可能</span>
          </h1>

          <p class="text-text-secondary text-lg md:text-xl leading-relaxed mb-10 max-w-2xl mx-auto">
            从科普知识到 GitHub 热门项目，一站式了解 AI 世界。
            <br class="hidden md:block" />
            每周自动拉取最新技术动态，不错过每一个重要突破。
          </p>

          <div class="flex flex-col sm:flex-row items-center justify-center gap-4">
            <NuxtLink to="/repos" class="btn-primary">
              浏览热门仓库
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/>
              </svg>
            </NuxtLink>
            <NuxtLink to="/articles/llm-explained" class="btn-ghost">
              开始学习 AI 知识
            </NuxtLink>
          </div>
        </div>

        <!-- 统计数字（等宽） -->
        <div class="grid grid-cols-2 md:grid-cols-4 gap-6 mt-20 max-w-4xl mx-auto">
          <div
            v-for="(stat, i) in heroStats"
            :key="stat.label"
            class="text-center reveal"
            :style="{ '--d': `${0.1 * (i + 1)}s` }"
          >
            <div class="display text-3xl md:text-4xl text-text-primary tnum">{{ stat.value }}</div>
            <div class="text-text-muted text-xs mt-1 tracking-wide">{{ stat.label }}</div>
          </div>
        </div>
      </div>
    </section>

    <!-- 本周热门仓库 -->
    <section class="py-16 md:py-20 border-t hairline">
      <div class="max-w-7xl mx-auto px-6">
        <div class="flex items-end justify-between mb-10">
          <div>
            <span class="kicker mb-2">本周精选</span>
            <h2 class="display text-2xl md:text-3xl text-text-primary">
              热门仓库
            </h2>
            <p class="text-text-muted text-sm mt-1">
              按 star 增长数排序 · 数据每周更新
            </p>
          </div>
          <NuxtLink to="/repos" class="link-underline text-sm text-text-secondary hover:text-accent-sienna hidden sm:flex items-center gap-1">
            查看全部
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/>
            </svg>
          </NuxtLink>
        </div>

        <div v-if="loading" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          <div v-for="i in 6" :key="i" class="card p-5 h-48 animate-pulse">
            <div class="h-5 bg-text-muted/15 rounded w-3/4 mb-4"></div>
            <div class="h-4 bg-text-muted/10 rounded w-full mb-2"></div>
            <div class="h-4 bg-text-muted/10 rounded w-5/6 mb-4"></div>
            <div class="h-6 bg-text-muted/10 rounded w-20"></div>
          </div>
        </div>

        <div v-else class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          <RepoCard
            v-for="(repo, i) in topRepos"
            :key="repo.id"
            :repo="repo"
            class="reveal"
            :style="{ '--d': `${0.05 * i}s` }"
          />
        </div>
      </div>
    </section>

    <!-- 主题分类 -->
    <section class="py-16 md:py-20 border-t hairline">
      <div class="max-w-7xl mx-auto px-6">
        <div class="text-center mb-12">
          <span class="kicker mb-2">按领域浏览</span>
          <h2 class="display text-2xl md:text-3xl text-text-primary">
            探索 AI 主题
          </h2>
          <p class="text-text-muted text-sm mt-1">
            按领域分类，深入了解不同方向的 AI 技术
          </p>
        </div>

        <div v-if="topicsLoading" class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <div v-for="i in 6" :key="i" class="card p-5 text-center animate-pulse">
            <div class="w-12 h-12 bg-text-muted/15 rounded mx-auto mb-3"></div>
            <div class="h-5 bg-text-muted/15 rounded w-20 mx-auto mb-2"></div>
            <div class="h-3 bg-text-muted/10 rounded w-16 mx-auto"></div>
          </div>
        </div>

        <div v-else class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <NuxtLink
            v-for="(topic, i) in topics"
            :key="topic.name"
            :to="`/topics/${topic.name}`"
            class="card p-5 text-center group reveal"
            :style="{ '--d': `${0.04 * i}s` }"
          >
            <div class="text-3xl mb-3">{{ topic.icon }}</div>
            <h3 class="display text-text-primary text-sm mb-1 group-hover:text-accent-sienna transition-colors">
              {{ topic.display_name }}
            </h3>
            <p class="text-text-muted text-xs tnum">{{ topic.repo_count }} 个仓库</p>
          </NuxtLink>
        </div>
      </div>
    </section>

    <!-- 科普文章推荐 -->
    <section class="py-16 md:py-20 border-t hairline">
      <div class="max-w-7xl mx-auto px-6">
        <div class="mb-10">
          <span class="kicker mb-2">从零开始</span>
          <h2 class="display text-2xl md:text-3xl text-text-primary">
            AI 科普文章
          </h2>
          <p class="text-text-muted text-sm mt-1">
            系统学习人工智能基础知识
          </p>
        </div>

        <div v-if="articlesLoading" class="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div v-for="i in 3" :key="i" class="card p-5 h-52 animate-pulse">
            <div class="h-6 bg-text-muted/10 rounded w-16 mb-4"></div>
            <div class="h-6 bg-text-muted/15 rounded w-full mb-3"></div>
            <div class="h-4 bg-text-muted/10 rounded w-full mb-2"></div>
            <div class="h-4 bg-text-muted/10 rounded w-4/5 mb-4"></div>
          </div>
        </div>

        <div v-else class="grid grid-cols-1 md:grid-cols-3 gap-5">
          <ArticleCard
            v-for="(article, i) in beginnerArticles"
            :key="article.id"
            :article="article"
            class="reveal"
            :style="{ '--d': `${0.06 * i}s` }"
          />
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import RepoCard from '~/components/RepoCard.vue'
import ArticleCard from '~/components/ArticleCard.vue'

const { fetchRepos, fetchTopics, fetchArticles, fetchStats } = useApi()

// 服务端预取：SSR 输出的 HTML 直接带数据，SEO 可抓取
const { data, pending } = await useAsyncData('home-overview', async () => {
  const [reposResult, topicsResult, articlesResult, statsResult] = await Promise.all([
    fetchRepos({ sort: 'weekly_gain', limit: 6 }),
    fetchTopics(),
    fetchArticles({ difficulty: 'beginner', limit: 3 }),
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
const topicsLoading = computed(() => pending.value)
const articlesLoading = computed(() => pending.value)

const topRepos = computed(() => data.value?.topRepos ?? [])
const topics = computed(() => data.value?.topics ?? [])
const beginnerArticles = computed(() => data.value?.beginnerArticles ?? [])

// Hero 统计
const heroStats = computed(() => {
  const stats = data.value?.stats
  if (!stats) {
    return [
      { value: '...', label: '收录仓库' },
      { value: '...', label: 'AI 主题' },
      { value: '...', label: '科普文章' },
      { value: '...', label: '本周新增' }
    ]
  }
  return [
    { value: stats.total_repos.toString(), label: '收录仓库' },
    { value: stats.total_topics.toString(), label: 'AI 主题' },
    { value: stats.total_articles.toString(), label: '科普文章' },
    { value: `+${stats.weekly_new_repos}`, label: '本周新增' }
  ]
})
</script>
