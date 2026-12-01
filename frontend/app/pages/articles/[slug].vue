<template>
  <div class="max-w-[1240px] mx-auto px-6 md:px-8 pt-6 pb-16">
    <div class="max-w-[760px] mx-auto">
      <!-- 返回 -->
      <NuxtLink to="/articles" class="inline-flex items-center gap-1.5 text-[12.5px] text-text-muted hover:text-text-primary transition-colors mb-7">
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M15 19l-7-7 7-7"/>
        </svg>
        文章
      </NuxtLink>

      <div v-if="loading" class="animate-pulse">
        <div class="h-8 bg-line rounded w-4/5 mb-4"></div>
        <div class="h-4 bg-line-soft rounded w-1/3 mb-8"></div>
        <div class="space-y-3">
          <div class="h-3.5 bg-line-soft rounded w-full"></div>
          <div class="h-3.5 bg-line-soft rounded w-full"></div>
          <div class="h-3.5 bg-line-soft rounded w-5/6"></div>
        </div>
      </div>

      <article v-else-if="article">
        <!-- 头部 -->
        <header class="pb-6 mb-8 border-b hairline">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11.5px] text-text-muted mb-3">
            <span>{{ difficultyLabel(article.difficulty) }}</span>
            <span>·</span>
            <span>{{ formatReadTime(article.read_time) }}</span>
            <span>·</span>
            <span>{{ formatDateFull(article.created_at) }}</span>
          </div>

          <h1 class="display text-[30px] md:text-[38px] leading-[1.15] text-text-primary mb-4">
            {{ article.title }}
          </h1>

          <p class="text-[15px] leading-relaxed text-text-secondary">{{ article.summary }}</p>

          <div v-if="article.tags?.length" class="flex flex-wrap gap-2 mt-5">
            <span
              v-for="tag in article.tags"
              :key="tag"
              class="text-[11.5px] text-text-muted border border-line rounded-chip px-1.5 py-0.5"
            >
              {{ tagLabel(tag) }}
            </span>
          </div>
        </header>

        <!-- 正文（后端已渲染 HTML） -->
        <div class="prose max-w-none" v-html="renderedContent"></div>

        <!-- 相关文章 -->
        <div v-if="relatedArticles.length" class="mt-14 pt-7 border-t hairline">
          <h2 class="text-[14px] font-bold text-text-primary mb-3">相关文章</h2>
          <ul class="divide-y divide-line-soft">
            <li v-for="a in relatedArticles" :key="a.id" class="py-3">
              <NuxtLink :to="`/articles/${a.slug}`" class="block group">
                <div class="text-[14px] font-semibold text-text-primary group-hover:text-accent">
                  {{ a.title }}
                </div>
                <div class="font-mono text-[11.5px] text-text-muted mt-1">
                  {{ difficultyLabel(a.difficulty) }} · {{ a.read_time }} min
                </div>
              </NuxtLink>
            </li>
          </ul>
        </div>
      </article>

      <div v-else class="py-16">
        <p class="text-[13px] text-text-secondary mb-3">文章不存在或已下线</p>
        <NuxtLink to="/articles" class="text-[13px] text-accent">返回文章列表</NuxtLink>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
const { fetchArticle } = useApi()
const { formatReadTime, formatDateFull, difficultyLabel } = useFormat()

const route = useRoute()
const slug = computed(() => route.params.slug as string)

// 服务端预取正文，SSR 输出即可被抓取
const { data: article, pending: loading } = await useAsyncData(
  () => `article-${slug.value}`,
  () => fetchArticle(slug.value)
)

const relatedArticles = computed(() => article.value?.related || [])

const tagLabels: Record<string, string> = {
  llm: 'LLM',
  rag: 'RAG',
  agent: 'Agent',
  transformer: 'Transformer',
  diffusion: 'Diffusion',
  mlops: 'MLOps'
}

const tagLabel = (tag: string) => tagLabels[tag] || tag

const renderedContent = computed(() => article.value?.content || '')
</script>

<style scoped>
/* 正文排版：正文墨色、行高放松、标题不动用衬线 */
.prose :deep(h2) {
  @apply text-[20px] font-bold text-text-primary mt-10 mb-3;
  letter-spacing: -0.02em;
}
.prose :deep(h3) {
  @apply text-[16px] font-bold text-text-primary mt-7 mb-2;
  letter-spacing: -0.01em;
}
.prose :deep(p) {
  @apply text-[15px] text-text-secondary my-4;
  line-height: 1.85;
}
.prose :deep(ul) {
  @apply text-[15px] text-text-secondary my-4 pl-5 list-disc;
  line-height: 1.85;
}
.prose :deep(ol) {
  @apply text-[15px] text-text-secondary my-4 pl-5 list-decimal;
  line-height: 1.85;
}
.prose :deep(li) {
  @apply my-1.5;
}
.prose :deep(strong) {
  @apply text-text-primary font-semibold;
}
.prose :deep(a) {
  @apply text-accent underline underline-offset-2 decoration-accent/30;
}
.prose :deep(a:hover) {
  @apply decoration-accent;
}
.prose :deep(blockquote) {
  @apply my-5 pl-4 pr-2 py-0.5 text-text-secondary;
  border-left: 2px solid var(--hairline);
}
.prose :deep(code) {
  @apply px-1 py-0.5 rounded text-[13px] font-mono;
  background: #f1f3f5;
  color: var(--ink);
}
.prose :deep(pre) {
  @apply my-5 overflow-x-auto;
  background: transparent;
  border: none;
  padding: 0;
}
.prose :deep(pre code) {
  @apply p-0;
  background: transparent;
  color: inherit;
}
.prose :deep(hr) {
  @apply my-8;
  border-color: var(--hairline);
}
.prose :deep(table) {
  @apply w-full my-5 border-collapse text-[13.5px];
}
.prose :deep(th) {
  @apply text-left text-text-primary font-semibold px-3 py-2;
  border-bottom: 1px solid var(--hairline);
  background: #fafbfc;
}
.prose :deep(td) {
  @apply text-text-secondary px-3 py-2;
  border-bottom: 1px solid #f0f2f4;
}
</style>
