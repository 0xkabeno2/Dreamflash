const { noop } = require('./noop');
const unsub = () => () => {};
const instance = noop({
  getToken: () => Promise.resolve(null),
  deleteToken: () => Promise.resolve(),
  getInitialNotification: () => Promise.resolve(null),
  onMessage: unsub,
  onNotificationOpenedApp: unsub,
  onTokenRefresh: unsub,
  setBackgroundMessageHandler: () => {},
  hasPermission: () => Promise.resolve(0),
  requestPermission: () => Promise.resolve(0),
  isDeviceRegisteredForRemoteMessages: false,
  registerDeviceForRemoteMessages: () => Promise.resolve(),
});
function messaging() {
  return instance;
}
messaging.AuthorizationStatus = { NOT_DETERMINED: -1, DENIED: 0, AUTHORIZED: 1, PROVISIONAL: 2, EPHEMERAL: 3 };
module.exports = messaging;
module.exports.default = messaging;
module.exports.AuthorizationStatus = messaging.AuthorizationStatus;
module.exports.getMessaging = () => instance;
