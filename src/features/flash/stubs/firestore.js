const { noop } = require('./noop');
const emptySnap = { docs: [], empty: true, size: 0, forEach: () => {} };
const emptyDoc = { exists: () => false, data: () => undefined, id: '' };
const db = noop({});
module.exports = {
  default: () => db,
  getFirestore: () => db,
  collection: () => ({}),
  query: () => ({}),
  where: () => ({}),
  doc: () => ({}),
  getDocs: () => Promise.resolve(emptySnap),
  getDoc: () => Promise.resolve(emptyDoc),
};
