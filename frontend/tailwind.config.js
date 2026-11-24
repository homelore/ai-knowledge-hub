/** @type {import('tailwindcss').Config} */
// 编辑档案风（Editorial Archive）设计令牌
// 暖白纸感底 + 墨黑文字 + 单一焦赭强调色；衬线标题 / 无衬线正文 / 等宽数字
export default {
  content: [
    './components/**/*.{vue,js,ts}',
    './pages/**/*.{vue,js,ts}',
    './app/**/*.{vue,js,ts}',
    './composables/**/*.{js,ts}'
  ],
  theme: {
    extend: {
      colors: {
        // 纸感背景层次
        bg: {
          DEFAULT: '#f3ede1',   // 主底：暖奶纸
          light: '#faf6ee',     // 卡片/区块：更亮的纸
          card: '#fbf8f2',      // 卡片内底
          soft: 'rgba(243, 237, 225, 0.85)'
        },
        // 墨色文字层次
        text: {
          primary: '#1c1917',   // 主墨
          secondary: '#4b463f', // 次墨
          muted: '#8a8478'      // 淡墨
        },
        // 主强调色：焦赭（burnt sienna）—— 全站唯一跳跃色
        accent: {
          DEFAULT: '#b8420f',
          sienna: '#b8420f',
          soft: 'rgba(184, 66, 15, 0.10)',
          // 次级点缀：统一调为低饱和大地色，保证整体协调（仍沿用旧类名避免断链）
          blue: '#2b4a7a',
          green: '#2f6b4f',
          purple: '#6d3b5c',
          gold: '#a8761a',
          pink: '#9c4a55',
          red: '#9c2a2a'
        },
        // 主题色（编辑档案风：低饱和印刷色）
        topic: {
          llm: '#9c3a12',
          rag: '#2d6a4f',
          agent: '#1d4e89',
          transformer: '#a8761a',
          diffusion: '#7c3a5c',
          mlops: '#5c5c5c'
        }
      },
      fontFamily: {
        // 标题：Fraunces（拉丁）+ 思源宋体回退，形成一致衬线感
        serif: ['Fraunces', 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', 'serif'],
        // 正文：Manrope（拉丁）+ 中文字体回退
        sans: ['Manrope', 'PingFang SC', 'Microsoft YaHei', 'Helvetica Neue', 'Arial', 'sans-serif'],
        // 数字/代码：JetBrains Mono
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace']
      },
      borderRadius: {
        card: '4px',     // 编辑风格：小圆角，接近直角
        chip: '2px'
      },
      boxShadow: {
        // 纸页阴影：柔和、暖调，无霓虹辉光
        card: '0 1px 2px rgba(28,25,23,0.04), 0 8px 24px -12px rgba(28,25,23,0.18)',
        cardHover: '0 2px 4px rgba(28,25,23,0.06), 0 18px 40px -16px rgba(28,25,23,0.28)',
        // 保留旧类名映射到纸感阴影，避免断链
        glow: '0 12px 32px -12px rgba(184,66,15,0.35)',
        glowBlue: '0 12px 32px -12px rgba(43,74,122,0.30)',
        glowGreen: '0 12px 32px -12px rgba(47,107,79,0.30)'
      },
      backgroundImage: {
        // 旧的渐变类重定义为纸感纯色/极淡纹理，保留类名不报错
        'gradient-text': 'linear-gradient(135deg, #1c1917 0%, #1c1917 100%)',
        'gradient-card': 'linear-gradient(180deg, #fbf8f2 0%, #faf6ee 100%)',
        'gradient-hero': 'radial-gradient(ellipse at top, rgba(184,66,15,0.06) 0%, transparent 60%)'
      },
      letterSpacing: {
        widest2: '0.18em'
      }
    }
  },
  plugins: []
}
