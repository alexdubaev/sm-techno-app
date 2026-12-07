const os = require('node:os');
const path = require('node:path');
module.exports = {
  testDir: __dirname,
  testMatch: 'roundcube.spec.cjs',
  outputDir: path.join(os.tmpdir(), 'sm-techno-release-mail-acceptance', 'synthetic', 'browser-results'),
  timeout: 100_000,
  expect: { timeout: 12_000 },
  workers: 1,
  use: { actionTimeout: 15_000, browserName: 'chromium', viewport: { width: 1440, height: 980 }, trace: 'off', screenshot: 'off' },
};
