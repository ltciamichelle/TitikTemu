/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        mint: '#C5F1E1',
        primary: '#2ED39A',
        accent: '#FF8A3D',
        'main-road': '#FFC93C',
        'map-base': '#EEF1F0',
        building: '#E1E5E4',
        ink: '#1E2A3A',
        muted: '#5D6B7A',
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
      },
      borderRadius: {
        card: 'var(--radius-card)',
        button: 'var(--radius-button)',
        pin: 'var(--radius-pin)',
      },
      boxShadow: {
        soft: '0 8px 24px rgba(30, 42, 58, 0.10)',
        'soft-sm': '0 4px 14px rgba(30, 42, 58, 0.08)',
      },
    },
  },
  plugins: [],
};
