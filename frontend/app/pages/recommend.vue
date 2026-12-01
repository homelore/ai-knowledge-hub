<template>
  <div class="max-w-[1240px] mx-auto px-6 md:px-8 pt-8 pb-14">
    <!-- 页头 -->
    <header class="mb-6 pb-5 border-b hairline">
      <h1 class="display text-[28px] md:text-[32px] text-text-primary">项目推荐</h1>
      <p class="text-[13px] text-text-secondary mt-1">
        三个问题，按你的方向、水平和偏好排序，并给出每个项目的第一步
      </p>
    </header>

    <!-- 未开始 -->
    <div v-if="stage === 'idle'" class="card p-6 md:p-8 max-w-[560px]">
      <p class="text-[14px] leading-relaxed text-text-secondary mb-5">
        不用注册、不用登录。回答三个问题，我们会告诉你每个项目
        <span class="text-text-primary font-medium">第一步该做什么</span>。
      </p>
      <button class="btn-primary" :disabled="loading" @click="start">
        {{ loading ? '准备中…' : '开始推荐' }}
      </button>
    </div>

    <!-- 提问 -->
    <div v-else-if="stage === 'question' && question" class="max-w-[720px]">
      <div class="card p-5 md:p-6">
        <div class="flex items-center justify-between mb-4">
          <span class="font-mono text-[11.5px] text-text-muted tnum">
            第 {{ answeredCount + 1 }} 步 / 共 3 步
          </span>
          <span class="font-mono text-[11.5px] text-text-muted">
            {{ engine === 'llm' ? 'LLM 排序' : '规则排序' }}
          </span>
        </div>

        <h2 class="text-[17px] font-bold text-text-primary mb-4">{{ question.text }}</h2>

        <div class="grid gap-2.5" :class="question.type === 'multi' ? 'sm:grid-cols-2' : ''">
          <button
            v-for="option in question.options"
            :key="option.value"
            class="text-left px-4 py-3 rounded-chip border transition-colors"
            :class="isSelected(option.value)
              ? 'border-accent/50 bg-accent-soft'
              : 'border-line bg-white hover:border-[#c9d0d6]'"
            @click="toggleOption(option.value)"
          >
            <div class="text-[13.5px] font-medium text-text-primary">{{ option.label }}</div>
            <div v-if="option.description" class="text-[12px] text-text-muted mt-0.5 leading-relaxed">
              {{ option.description }}
            </div>
          </button>
        </div>

        <div v-if="question.type === 'multi'" class="mt-5 flex items-center justify-between">
          <span class="text-[12px] text-text-muted">可多选，至少选 1 个</span>
          <button
            class="btn-primary disabled:opacity-40"
            :disabled="selected.length === 0 || loading"
            @click="confirmMulti"
          >
            {{ loading ? '推荐中…' : '下一步' }}
          </button>
        </div>

        <p class="text-[11.5px] text-text-muted mt-4">
          也可以直接打字告诉我，例如「我是刚入门的学生，想做 RAG 项目」
        </p>
      </div>

      <p v-if="error" class="text-[12.5px] text-[#c0392b] mt-3">{{ error }}</p>
    </div>

    <!-- 结果 -->
    <div v-else-if="stage === 'result'">
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4 pb-4 border-b hairline">
        <div class="text-[13px] text-text-secondary">
          为你选出 <span class="font-mono text-text-primary tnum">{{ results.length }}</span> 个项目
          <span class="text-text-muted ml-1.5">（{{ engine === 'llm' ? 'LLM 排序' : '规则排序' }}）</span>
        </div>
        <div class="flex items-center gap-4">
          <button class="btn-ghost disabled:opacity-50" :disabled="loading" @click="refresh">换一批</button>
          <button class="text-[12.5px] text-text-secondary hover:text-text-primary" @click="reset">重新开始</button>
        </div>
      </div>

      <div class="grid gap-3 md:grid-cols-2">
        <article v-for="item in results" :key="item.repo_id" class="card p-5">
          <div class="flex items-start justify-between gap-3 mb-1.5">
            <a
              :href="item.url || `/repos/${item.repo_id}`"
              :target="item.url ? '_blank' : '_self'"
              rel="noopener"
              class="text-[14.5px] font-bold text-text-primary hover:text-accent line-clamp-1"
              @click="clickRepo(item)"
            >
              {{ item.full_name }}
            </a>
            <span class="font-mono text-[11.5px] text-text-muted shrink-0 tnum">{{ formatNumber(item.stars) }} star</span>
          </div>

          <p class="text-[12.5px] text-text-secondary leading-relaxed line-clamp-2 mb-3">
            {{ item.description }}
          </p>

          <!-- 推荐理由 -->
          <div class="bg-[#f7f8f9] border-l-2 border-accent pl-3 pr-3 py-2.5 mb-3">
            <div class="text-[11px] text-text-muted mb-1">为什么推荐</div>
            <p class="text-[12.5px] text-text-secondary leading-relaxed">{{ item.reason }}</p>
          </div>

          <!-- 第一步 -->
          <div class="text-[12.5px] mb-3">
            <span class="font-mono text-[11px] text-text-muted mr-2">第一步</span>
            <span class="text-text-secondary">{{ item.first_step }}</span>
          </div>

          <div class="flex flex-wrap gap-1.5 mb-3">
            <span
              v-for="topic in item.topics.slice(0, 3)"
              :key="topic"
              class="text-[11.5px] text-text-muted border border-line rounded-chip px-1.5 py-0.5"
            >
              {{ topic }}
            </span>
          </div>

          <!-- 关联文章 -->
          <div v-if="item.related_articles?.length" class="border-t hairline pt-2.5 mb-2.5">
            <div class="text-[11px] text-text-muted mb-1">先补概念</div>
            <NuxtLink
              v-for="article in item.related_articles"
              :key="article.slug"
              :to="`/articles/${article.slug}`"
              class="block text-[12px] text-text-secondary hover:text-accent line-clamp-1"
            >
              {{ article.title }}
            </NuxtLink>
          </div>

          <div class="flex items-center justify-between pt-2.5 border-t hairline">
            <NuxtLink :to="`/repos/${item.repo_id}`" class="text-[12.5px] text-accent" @click="clickRepo(item)">
              查看详情
            </NuxtLink>
            <button class="text-[11.5px] text-text-muted hover:text-text-primary" @click="skip(item.repo_id)">
              不感兴趣
            </button>
          </div>
        </article>
      </div>
    </div>

    <p v-if="error && stage !== 'question'" class="text-[12.5px] text-[#c0392b] mt-4">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
useHead({ title: '项目推荐 · AI Knowledge Hub' })

const {
  stage, question, results, engine, loading, error,
  start, answer, refresh, skip, clickRepo, reset,
} = useRecommend()

const selected = ref<string[]>([])
const answeredCount = ref(0)

const isSelected = (value: string) => selected.value.includes(value)

const toggleOption = (value: string) => {
  if (question.value?.type === 'multi') {
    selected.value = isSelected(value)
      ? selected.value.filter((v) => v !== value)
      : [...selected.value, value]
    return
  }
  // 单选：直接提交
  submit(value)
}

const confirmMulti = () => {
  if (!selected.value.length || !question.value) return
  submit(selected.value)
}

const submit = async (value: string | string[]) => {
  if (!question.value) return
  const id = question.value.id
  selected.value = []
  answeredCount.value += 1
  await answer(id, value)
}

const formatNumber = (value: number) => {
  if (!value) return '0'
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)
}
</script>

<style scoped>
.line-clamp-1 {
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.line-clamp-2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
