const { noop } = require('./noop');
class PostHog {
  constructor() {
    return noop({ optedOut: true });
  }
}
module.exports = { PostHog, default: PostHog, PostHogProvider: ({ children }) => children, usePostHog: () => noop({}) };
