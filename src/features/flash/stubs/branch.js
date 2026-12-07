const { noop } = require('./noop');
const branch = noop({ subscribe: () => () => {} });
module.exports = branch;
module.exports.default = branch;
