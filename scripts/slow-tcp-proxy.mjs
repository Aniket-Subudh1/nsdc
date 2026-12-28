// Forwards a local port to another local port and holds each packet back for a few milliseconds, so
// a test database on this machine answers as slowly as one across a network.
//   node scripts/slow-tcp-proxy.mjs <listenPort> <targetPort> <delayMs each way>
import { connect, createServer } from "node:net";

const [listenPort, targetPort, delayMs] = process.argv.slice(2).map(Number);

function relay(from, to) {
  from.on("data", (chunk) => setTimeout(() => to.writable && to.write(chunk), delayMs));
  from.on("end", () => setTimeout(() => to.end(), delayMs));
  from.on("error", () => to.destroy());
}

createServer({ noDelay: true }, (client) => {
  const upstream = connect({ host: "127.0.0.1", noDelay: true, port: targetPort });
  relay(client, upstream);
  relay(upstream, client);
}).listen(listenPort, "127.0.0.1");
