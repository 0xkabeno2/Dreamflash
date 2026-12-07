/* Dreamflash: removed third-party SDKs (AppsFlyer, PostHog, Branch, Firebase) resolve here.
 * Every call is a no-op that is both callable (an unsubscribe) and awaitable (resolves undefined). */
function result(value) {
  const fn = function () {};
  fn.then = function (resolve) {
    return Promise.resolve(value).then(resolve);
  };
  return fn;
}
function noop(overrides) {
  const target = function () {};
  const proxy = new Proxy(target, {
    get(_t, prop) {
      if (overrides && prop in overrides) return overrides[prop];
      if (prop === 'then' || prop === Symbol.toPrimitive || prop === Symbol.iterator || prop === 'toJSON') return undefined;
      if (prop === '__esModule') return false;
      if (prop === 'default') return proxy;
      return function () {
        return result(undefined);
      };
    },
    apply() {
      return noop(overrides);
    },
    construct() {
      return noop(overrides);
    },
  });
  return proxy;
}
module.exports = { noop, result };
