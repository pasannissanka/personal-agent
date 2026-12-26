/** The one file here that may use a socket module (C-03). It takes a path and nothing else, so no host and no port. */
import { connect, createServer, type Server, type Socket } from "node:net";

export const listenAt = (path: string, onSocket: (socket: Socket) => void): Promise<Server> =>
  new Promise((resolve, reject) => {
    const server = createServer(onSocket);
    server.once("error", reject);
    server.listen({ path }, () => {
      server.off("error", reject);
      resolve(server);
    });
  });

export const connectTo = (path: string): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = connect({ path });
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
  });
