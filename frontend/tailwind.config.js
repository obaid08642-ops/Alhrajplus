/** Shaary identity (batch 1): colors resolve to CSS tokens in
 * src/index.css; no sky/navy/gold, no gradient utilities. */
/** @type {import('tailwindcss').Config} */
module.exports = {
    darkMode: ["class"],
    content: ["./src/**/*.{js,jsx,ts,tsx}", "./public/index.html"],
    theme: {
        extend: {
            fontFamily: {
                heading: ['-apple-system','BlinkMacSystemFont','system-ui','"Segoe UI"','Roboto','"Helvetica Neue"','Arial','"Noto Sans Arabic"','sans-serif'],
                body: ['-apple-system','BlinkMacSystemFont','system-ui','"Segoe UI"','Roboto','"Helvetica Neue"','Arial','"Noto Sans Arabic"','sans-serif'],
                arabic: ['-apple-system','BlinkMacSystemFont','system-ui','"Segoe UI"','Roboto','"Helvetica Neue"','Arial','"Noto Sans Arabic"','sans-serif'],
                'arabic-body': ['-apple-system','BlinkMacSystemFont','system-ui','"Segoe UI"','Roboto','"Helvetica Neue"','Arial','"Noto Sans Arabic"','sans-serif'],
                latin: ['-apple-system','BlinkMacSystemFont','system-ui','"Segoe UI"','Roboto','"Helvetica Neue"','Arial','"Noto Sans Arabic"','sans-serif'],
            },
            fontSize: {
                // Identity scale rebound (2026-12-31): Tailwind's default
                // xs/sm/base/lg/xl/2xl (12/14/16/18/20/24) now resolve to
                // the brief scale 11/13/15/19/19/24, so the ~2.2k existing
                // text-xs/sm/base call sites render on-token instead of
                // 1px over it. 3xl+ stay display sizes (counted by the
                // design ratchet as the remaining off-scale text).
                xs: ['11px', { lineHeight: '1.4' }],
                sm: ['13px', { lineHeight: '1.45' }],
                base: ['15px', { lineHeight: '1.55' }],
                lg: ['19px', { lineHeight: '1.35' }],
                xl: ['19px', { lineHeight: '1.35' }],
                '2xl': ['24px', { lineHeight: '1.3' }],
                h1: ['24px', { lineHeight: '1.3', fontWeight: '700' }],
                h2: ['19px', { lineHeight: '1.35', fontWeight: '700' }],
                body: ['15px', { lineHeight: '1.55' }],
                small: ['13px', { lineHeight: '1.45' }],
                caption: ['13px', { lineHeight: '1.45' }],
                label: ['11px', { lineHeight: '1.4', fontWeight: '700' }],
                min: ['11px', { lineHeight: '1.4' }],
            },
            borderRadius: {
                // Identity radius set {12,16,20,22,24,28,32,999} rebound
                // (2026-12-31): bare rounded was 4px and md 18px (both
                // off-token); xl/2xl/3xl step up to the card/sheet radii
                // the surfaces already use via rounded-[20px]/sheet.
                DEFAULT: '12px',
                sm: '12px',
                md: '16px',
                lg: 'var(--radius)',
                xl: '16px',
                '2xl': '20px',
                '3xl': '28px',
                full: '999px',
                card: '20px',
                category: '22px',
                sheet: '28px',
                pill: '999px',
                '4xl': '2rem',
            },
            colors: {
                background: 'hsl(var(--background))',
                foreground: 'hsl(var(--foreground))',
                card: { DEFAULT: 'hsl(var(--card))', foreground: 'hsl(var(--card-foreground))' },
                popover: { DEFAULT: 'hsl(var(--popover))', foreground: 'hsl(var(--popover-foreground))' },
                primary: { DEFAULT: 'var(--primary)', hover: 'var(--primary-hover)', strong: 'var(--primary-strong)', text: 'var(--primary-text)', tint: 'var(--primary-tint)', 'tint-bg': 'var(--primary-tint-bg)', foreground: 'var(--on-primary)' },
                lime: { DEFAULT: 'var(--lime)', foreground: 'var(--on-lime)' },
                notify: { DEFAULT: 'var(--notify)', foreground: 'var(--on-notify)' },
                secondary: { DEFAULT: 'hsl(var(--secondary-shad))', foreground: 'hsl(var(--secondary-foreground))' },
                muted: { DEFAULT: 'hsl(var(--muted))', foreground: 'hsl(var(--muted-foreground))' },
                accent: { DEFAULT: 'hsl(var(--accent-shad))', foreground: 'hsl(var(--accent-foreground))' },
                destructive: { DEFAULT: 'hsl(var(--destructive))', foreground: 'hsl(var(--destructive-foreground))' },
                success: 'var(--success)',
                warning: 'var(--warning)',
                danger: 'var(--danger)',
                surface: 'var(--surface)',
                border: 'hsl(var(--border-shad))',
                input: 'hsl(var(--input))',
                ring: 'hsl(var(--ring))',
            },
            boxShadow: {
                card: 'var(--shadow-card)',
                raised: 'var(--shadow-raised)',
                sheet: 'var(--shadow-sheet)',
                dialog: 'var(--shadow-dialog)',
            },
            keyframes: {
                'accordion-down': { from: { height: '0' }, to: { height: 'var(--radix-accordion-content-height)' } },
                'accordion-up': { from: { height: 'var(--radix-accordion-content-height)' }, to: { height: '0' } },
                'fade-up': { from: { opacity: '0', transform: 'translateY(12px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
                'skeleton-pulse': { '0%,100%': { opacity: '1' }, '50%': { opacity: '0.55' } },
            },
            animation: {
                'accordion-down': 'accordion-down 0.2s ease-out',
                'accordion-up': 'accordion-up 0.2s ease-out',
                'fade-up': 'fade-up 0.6s cubic-bezier(0.22, 1, 0.36, 1) both',
                'skeleton-pulse': 'skeleton-pulse 1.4s ease-in-out infinite',
            },
        }
    },
    plugins: [require("tailwindcss-animate")],
};
