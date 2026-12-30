// Hooks + a11y gate (P12). The craco/webpack eslint only ever ran
// react-hooks; eslint-plugin-jsx-a11y sat in devDependencies unwired,
// so a11y regressions were invisible. This flat config is the
// reproducible measurement: `yarn lint` (eslint src).
// Severities are the plugins' own recommended ones -- not weakened.
// Remaining known violations (documented, not disabled):
//   media-has-caption x9 -- live-call / user-uploaded media has no
//     caption track to attach; an empty <track> would be a fake.
//   no-autofocus x6 -- OTP/offer/dialog fields focus after an
//     explicit user action; removing it harms the flow it serves.
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";

export default [
    {
        files: ["src/**/*.js"],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: "module",
            parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: { "react-hooks": reactHooks, "jsx-a11y": jsxA11y },
        rules: {
            "react-hooks/rules-of-hooks": "error",
            "react-hooks/exhaustive-deps": "warn",
            ...jsxA11y.configs.recommended.rules,
        },
    },
];
