import { IPC_PROTOCOL_VERSION, type IpcFrame } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { WebSocket } from "ws";

/** A page's WebSocket past its `hello`, as a browser with this session opens it; `running` closes it. */
export async function openUiTab(
  url: string,
  page: { readonly headers: Readonly<Record<string, string>>; readonly secret: string; readonly sessionId: string },
  running: (() => unknown)[],
) {
  const socket = new WebSocket(url, { headers: page.headers });
  running.push(() => socket.terminate());
  const frames: IpcFrame[] = [];
  let code: number | undefined;
  socket.on("message", (data: Buffer) => frames.push(JSON.parse(data.toString("utf8")) as IpcFrame));
  socket.on("close", (given) => (code = given));
  await new Promise<void>((resolve, reject) => {
    socket.on("open", () => resolve());
    socket.on("error", reject);
  });
  const { secret: token, sessionId } = page;
  socket.send(`${JSON.stringify({ type: "hello", protocolVersion: IPC_PROTOCOL_VERSION, token, sessionId })}\n`);
  await waitFor(() => frames.length > 0 || code !== undefined);
  let asked = 0;
  return {
    ready: frames[0]?.type === "ready",
    closedWith: () => code,
    ask: async (command: string, payload: unknown): Promise<IpcFrame | undefined> => {
      const requestId = `t${String((asked += 1))}`;
      socket.send(`${JSON.stringify({ type: "request", requestId, command, payload })}\n`);
      const answer = (): IpcFrame | undefined => frames.find((frame) => frame.type === "response" && frame.requestId === requestId);
      await waitFor(() => answer() !== undefined);
      return answer();
    },
  };
}
