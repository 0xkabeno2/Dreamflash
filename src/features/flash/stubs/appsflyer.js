const { noop } = require('./noop');
const client = noop({});
module.exports = client;
module.exports.default = client;
