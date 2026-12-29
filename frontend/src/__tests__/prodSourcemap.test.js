// Production builds must not ship source maps (2026-12-29 audit:
// 104 public .map files, ~58% of the deploy, full original source
// served immutable). Dev keeps maps for debugging.
const path = require('path');

function loadConfigure(nodeEnv) {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = nodeEnv;
  const fs = require('fs');
  const configPath = fs.realpathSync(
    path.join(__dirname, '..', '..', 'craco.config.js'));
  jest.resetModules();
  try {
    return require(configPath).webpack.configure;
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev;
    jest.resetModules();
  }
}

test('production webpack config disables devtool/source maps', () => {
  const configure = loadConfigure('production');
  const cfg = configure({ plugins: [], devtool: 'source-map' });
  expect(cfg.devtool).toBe(false);
});

test('development webpack config keeps devtool untouched', () => {
  const configure = loadConfigure('development');
  const cfg = configure({ plugins: [], devtool: 'eval-source-map' });
  expect(cfg.devtool).toBe('eval-source-map');
});
