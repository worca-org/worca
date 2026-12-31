// Usage: node shim.mjs <socket>. Passes the model's browser requests to the go-between outside its container, and nothing else.
import { connect } from 'node:net';

const socket = connect(process.argv[2]);
process.stdin.pipe(socket);
socket.pipe(process.stdout);
socket.on('error', () => process.exit(1));
socket.on('close', () => process.exit(0));
