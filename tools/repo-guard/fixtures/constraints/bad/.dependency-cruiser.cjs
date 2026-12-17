module.exports = {
  forbidden: [
    { name: 'C-24-no-app-to-app', severity: 'error', from: {}, to: {} },
    { name: `C-24-allowed-deps-${'apps/host'.replace(/\//g, '-')}`, severity: 'error', from: {}, to: {} },
    { name: 'C-99-orphan-rule', severity: 'error', from: {}, to: {} },
    { name: 'no-circular', severity: 'error', from: {}, to: {} },
  ],
};
