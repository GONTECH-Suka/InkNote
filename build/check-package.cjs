const { inspect, check } = require('../scripts/package-size.cjs');

module.exports = async context => {
  if (context.electronPlatformName !== 'win32') return;
  const report = inspect(context.appOutDir);
  check(report);
  console.log(`InkNote package: ${(report.installedBytes / 1024 ** 2).toFixed(1)} MiB installed, ${(report.archiveBytes / 1024 ** 2).toFixed(1)} MiB app.asar`);
};
