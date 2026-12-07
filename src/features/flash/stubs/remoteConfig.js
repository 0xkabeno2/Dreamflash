const instance = {
  setConfigSettings: () => Promise.resolve(),
  setDefaults: () => Promise.resolve(),
  fetchAndActivate: () => Promise.resolve(false),
  fetch: () => Promise.resolve(),
  activate: () => Promise.resolve(false),
  getAll: () => ({}),
  getValue: () => ({ asString: () => '', asBoolean: () => false, asNumber: () => 0, getSource: () => 'static' }),
  onConfigUpdated: () => () => {},
};
function remoteConfig() {
  return instance;
}
module.exports = remoteConfig;
module.exports.default = remoteConfig;
