const { noop } = require('./noop');
const app = noop({ name: '[DEFAULT]', options: {} });
module.exports = { getApp: () => app, default: () => app, firebase: noop({ app: () => app, apps: [] }) };
