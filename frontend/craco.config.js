// craco.config.js
const path = require("path");
require("dotenv").config();

// Check if we're in development/preview mode (not production build)
// Craco sets NODE_ENV=development for start, NODE_ENV=production for build
const isDevServer = process.env.NODE_ENV !== "production";

// Environment variable overrides
const config = {
  enableHealthCheck: process.env.ENABLE_HEALTH_CHECK === "true",
};

// Conditionally load health check modules only if enabled
let WebpackHealthPlugin;
let setupHealthEndpoints;
let healthPluginInstance;

if (config.enableHealthCheck) {
  WebpackHealthPlugin = require("./plugins/health-check/webpack-health-plugin");
  setupHealthEndpoints = require("./plugins/health-check/health-endpoints");
  healthPluginInstance = new WebpackHealthPlugin();
}

let webpackConfig = {
  eslint: {
    configure: {
      // jsx-a11y must be wired here too, not only in the flat
      // eslint.config.mjs gate: otherwise the build's ESLint does
      // not know jsx-a11y/* rules and a documented per-line disable
      // for live-call media fails CI as an unknown-rule error.
      extends: ["plugin:react-hooks/recommended", "plugin:jsx-a11y/recommended"],
      rules: {
        "react-hooks/rules-of-hooks": "error",
        "react-hooks/exhaustive-deps": "warn",
      },
    },
  },
  webpack: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
    configure: (webpackConfig) => {

      // Production source maps were shipped to Pages and served
      // publicly with immutable caching (2026-12-29 audit: 104 .map
      // files, ~14.3MB of a ~24.6MB build -- 58% of every deploy --
      // including full original source). Disable them in production
      // builds only; the dev server keeps its maps. Tradeoff: prod
      // stack traces stay minified, which is the standard public-site
      // posture; reproduce issues on staging/dev instead.
      if (!isDevServer) {
        webpackConfig.devtool = false;
      }

      // Add ignored patterns to reduce watched directories
        webpackConfig.watchOptions = {
          ...webpackConfig.watchOptions,
          ignored: [
            '**/node_modules/**',
            '**/.git/**',
            '**/build/**',
            '**/dist/**',
            '**/coverage/**',
            '**/public/**',
        ],
      };

      // Add health check plugin to webpack if enabled
      if (config.enableHealthCheck && healthPluginInstance) {
        webpackConfig.plugins.push(healthPluginInstance);
      }
      return webpackConfig;
    },
  },
};

webpackConfig.devServer = (devServerConfig) => {
  // Add health check endpoints if enabled
  if (config.enableHealthCheck && setupHealthEndpoints && healthPluginInstance) {
    const originalSetupMiddlewares = devServerConfig.setupMiddlewares;

    devServerConfig.setupMiddlewares = (middlewares, devServer) => {
      // Call original setup if exists
      if (originalSetupMiddlewares) {
        middlewares = originalSetupMiddlewares(middlewares, devServer);
      }

      // Setup health endpoints
      setupHealthEndpoints(devServer, healthPluginInstance);

      return middlewares;
    };
  }

  return devServerConfig;
};

// Jest must resolve the same "@/..." alias webpack/jsconfig define,
// otherwise suites importing "@/lib/api" fail to even load.
webpackConfig.jest = {
  configure: (jestConfig) => {
    jestConfig.moduleNameMapper = {
      ...(jestConfig.moduleNameMapper || {}),
      "^@/(.*)$": "<rootDir>/src/$1",
    };
    return jestConfig;
  },
};

module.exports = webpackConfig;
