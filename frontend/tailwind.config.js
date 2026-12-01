/** @type {import('tailwindcss').Config} */
// 浅色数据面板风：冷灰底 + 白卡 + 发丝线 + 单一钴蓝强调色
// 标题 Manrope 800 / 正文 Manrope / 数字 JetBrains Mono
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
        // 表面层次
        bg: {
          DEFAULT: '#f6f7f8',   // 页面底：冷灰
          light: '#ffffff',     // 区块底
          card: '#ffffff',      // 卡片底
          soft: '#ffffff'       // 顶栏（不透明，取消毛玻璃）
        },
        // 墨色文字层次
        text: {
          primary: '#15181c',   // 主文字
          secondary: '#586069', // 次要文字
          muted: '#6b7480'      // 弱化文字（对比度 4.6:1）
        },
        // 发丝线
        line: {
          DEFAULT: '#e5e8eb',
          soft: '#f0f2f4'
        },
        // 唯一强调色：钴蓝（旧类名 accent-sienna 保留为同值，避免断链）
        accent: {
          DEFAULT: '#2557d6',
          sienna: '#2557d6',
          soft: 'rgba(37, 87, 214, 0.09)',
          blue: '#2557d6',
          green: '#137a4b',
          purple: '#5b4a8a',
          gold: '#a8761a',
          pink: '#a3496a',
          red: '#c0392b'
        },
        // 主题色：统一收敛为墨灰，强调色只在交互上出现
        topic: {
          llm: '#5c6570',
          rag: '#5c6570',
          agent: '#5c6570',
          transformer: '#5c6570',
          diffusion: '#5c6570',
          mlops: '#5c6570'
        }
      },
      fontFamily: {
        serif: ['Fraunces', 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', 'serif'],
        sans: ['Manrope', 'PingFang SC', 'Microsoft YaHei', 'Helvetica Neue', 'Arial', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace']
      },
      borderRadius: {
        card: '12px',
        chip: '6px'
      },
      boxShadow: {
        card: '0 1px 2px rgba(21, 24, 28, 0.05)',
        cardHover: '0 2px 8px rgba(21, 24, 28, 0.07)',
        glow: '0 1px 2px rgba(21, 24, 28, 0.05)',
        glowBlue: '0 1px 2px rgba(21, 24, 28, 0.05)',
        glowGreen: '0 1px 2px rgba(21, 24, 28, 0.05)'
      },
      backgroundImage: {
        // 旧的渐变类统一退回纯色，保留类名不报错
        'gradient-text': 'linear-gradient(180deg, #15181c 0%, #15181c 100%)',
        'gradient-card': 'linear-gradient(180deg, #ffffff 0%, #ffffff 100%)',
        'gradient-hero': 'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0) 100%)'
      },
      letterSpacing: {
        widest2: '0.02em'
      }
    }
  },
  plugins: []
}
