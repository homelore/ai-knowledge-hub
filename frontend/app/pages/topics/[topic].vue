<template>
  <div class="max-w-[1240px] mx-auto px-6 md:px-8 pt-6 pb-14">
    <NuxtLink to="/repos" class="inline-flex items-center gap-1.5 text-[12.5px] text-text-muted hover:text-text-primary transition-colors mb-6">
      <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M15 19l-7-7 7-7"/>
      </svg>
      仓库
    </NuxtLink>

    <div v-if="loading" class="animate-pulse mb-8">
      <div class="h-8 bg-line rounded w-48 mb-3"></div>
      <div class="h-4 bg-line-soft rounded w-96 max-w-full"></div>
    </div>

    <template v-else-if="topic">
      <!-- 主题头部 -->
      <header class="pb-6 mb-6 border-b hairline">
        <div class="flex flex-wrap items-baseline justify-between gap-3">
          <h1 class="display text-[28px] md:text-[32px] text-text-primary">{{ topic.display_name }}</h1>
          <span class="font-mono text-[12px] text-text-muted tnum">{{ topic.repo_count }} 个仓库</span>
        </div>
        <p v-if="topic.description" class="text-[14px] leading-relaxed text-text-secondary mt-2 max-w-[720px]">
          {{ topic.description }}
        </p>
      </header>

      <!-- 相关仓库 -->
      <section class="mb-10">
        <div class="flex items-baseline justify-between mb-3">
          <h2 class="text-[14px] font-bold text-text-primary">相关仓库</h2>
          <span class="font-mono text-[11.5px] text-text-muted tnum">显示 {{ topicRepos.length }} / {{ topic.repo_count }}</span>
        </div>

        <div class="card overflow-hidden">
          <div class="hidden sm:grid grid-cols-[minmax(0,1fr)_120px_84px_72px] gap-3 px-4 py-2.5 border-b hairline text-[11.5px] text-text-muted">
            <span>仓库</span><span>语言</span><span class="text-right">star</span><span class="text-right">fork</span>
          </div>

          <div v-if="reposLoading" class="divide-y divide-line-soft">
            <div v-for="i in 5" :key="i" class="px-4 py-4 animate-pulse">
              <div class="h-3.5 bg-line rounded w-1/3 mb-2"></div>
              <div class="h-3 bg-line-soft rounded w-2/3"></div>
            </div>
          </div>

          <p v-else-if="!topicRepos.length" class="px-4 py-10 text-[13px] text-text-muted">该主题下暂无仓库</p>

          <ul v-else class="divide-y divide-line-soft">
            <li
              v-for="repo in topicRepos"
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
      </section>

      <!-- 相关主题 -->
      <section v-if="relatedTopics.length" class="mb-10">
        <h2 class="text-[14px] font-bold text-text-primary mb-3">相关主题</h2>
        <div class="flex flex-wrap gap-2">
          <NuxtLink
            v-for="t in relatedTopics"
            :key="t.name"
            :to="`/topics/${t.name}`"
            class="text-[12px] text-text-secondary border border-line rounded-chip px-2.5 py-1 hover:border-[#c9d0d6] hover:text-text-primary transition-colors"
          >
            {{ t.display_name }}
          </NuxtLink>
        </div>
      </section>

      <!-- 相关文章 -->
      <section v-if="relatedArticles.length">
        <h2 class="text-[14px] font-bold text-text-primary mb-3">相关文章</h2>
        <ul class="divide-y divide-line-soft border-t hairline">
          <li v-for="article in relatedArticles" :key="article.id" class="py-3.5">
            <NuxtLink :to="`/articles/${article.slug}`" class="block group">
              <div class="text-[14px] font-semibold text-text-primary group-hover:text-accent">
                {{ article.title }}
              </div>
              <p class="text-[12.5px] text-text-secondary mt-1 line-clamp-2">{{ article.summary }}</p>
              <div class="font-mono text-[11.5px] text-text-muted mt-1">
                {{ difficultyLabel(article.difficulty) }} · {{ article.read_time }} min
              </div>
            </NuxtLink>
          </li>
        </ul>
      </section>
    </template>

    <div v-else class="py-16">
      <p class="text-[13px] text-text-secondary mb-3">主题不存在</p>
      <NuxtLink to="/repos" class="text-[13px] text-accent">返回仓库列表</NuxtLink>
    </div>
  </div>
</template>

<script setup lang="ts">
const { fetchTopic, fetchTopicRepos, fetchTopics, fetchArticles } = useApi()
const { formatNumber, difficultyLabel } = useFormat()

const route = useRoute()
const topicName = computed(() => route.params.topic as string)

// 服务端预取：主题信息 + 仓库 + 相关文章
const { data, pending } = await useAsyncData(
  () => `topic-page-${topicName.value}`,
  async () => {
    const [topicData, reposData, topicsData, articlesData] = await Promise.all([
      fetchTopic(topicName.value),
      fetchTopicRepos(topicName.value),
      fetchTopics(),
      fetchArticles({ tag: topicName.value, limit: 3 })
    ])
    return {
      topic: topicData,
      repos: reposData,
      topics: topicsData,
      articles: articlesData
    }
  }
)

const loading = computed(() => pending.value)
const reposLoading = computed(() => pending.value)

const topic = computed(() => data.value?.topic ?? null)
const topicRepos = computed(() => data.value?.repos ?? [])
const allTopics = computed(() => data.value?.topics ?? [])
const relatedArticles = computed(() => data.value?.articles ?? [])

const relatedTopics = computed(() =>
  allTopics.value.filter(t => t.name !== topicName.value).slice(0, 5)
)
</script>

<style scoped>
.line-clamp-2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
