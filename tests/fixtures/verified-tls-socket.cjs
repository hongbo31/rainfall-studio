const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { isIP } = require('node:net');

function connect(options) {
  assert.equal(isIP(options.host), 4);
  assert.equal(typeof options.servername, 'string');
  assert.equal(options.rejectUnauthorized, true);

  const socket = new EventEmitter();
  socket.authorized = false;
  socket.destroyed = false;
  socket.writable = true;
  socket.destroy = () => {
    if (!socket.destroyed) {
      socket.destroyed = true;
      socket.writable = false;
      queueMicrotask(() => socket.emit('close'));
    }
    return socket;
  };
  queueMicrotask(() => {
    if (socket.destroyed) return;
    socket.authorized = true;
    socket.emit('secureConnect');
  });
  return socket;
}

module.exports = { connect };
