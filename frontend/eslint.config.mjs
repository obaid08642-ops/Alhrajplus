// Hooks + a11y gate (P12). The craco/webpack eslint only ever ran
// react-hooks; eslint-plugin-jsx-a11y sat in devDependencies unwired,
// so a11y regressions were invisible. This flat config is the
// reproducible measurement: `yarn lint` (eslint src).
// Severities are the plugins' own recommended ones -- not weakened.
// media-has-caption: recorded media carries a real
// <track kind="captions"> bound to captions_url/video_captions when
// the API supplies one (src/lib/captions.js; the backend does not
// generate caption files yet, so the track is inert until it does).
// Live-call media (4 elements) has no caption source by nature and
// carries a documented per-line disable. no-autofocus: fields
// revealed by a user action use useFocusOnMount instead.
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";
import globals from "globals";

export default [
    {
        files: ["src/**/*.js", "src/**/*.jsx"],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: "module",
            parserOptions: { ecmaFeatures: { jsx: true } },
            globals: {
                ...globals.browser, ...globals.node,
                ...globals.jest, ...globals.serviceworker,
            },
        },
        plugins: { "react-hooks": reactHooks, "jsx-a11y": jsxA11y },
        rules: {
            // no-undef was missing: MapPage and the licence panel
            // shipped referencing state declared in sibling
            // components and crashed at render (post-738 audit).
            "no-undef": "error",
            "react-hooks/rules-of-hooks": "error",
            "react-hooks/exhaustive-deps": "warn",
            ...jsxA11y.configs.recommended.rules,
        },
    },
];
