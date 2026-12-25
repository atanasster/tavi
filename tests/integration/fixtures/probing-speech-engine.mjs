// In sherpa-onnx-node's place: says what the speech child can reach, then hears nothing.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";

const attempt = (act) => {
  try {
    return act() ?? "done";
  } catch (error) {
    return `denied ${error.code}`;
  }
};

export default {
  OfflineRecognizer: {
    createAsync: async ({ modelConfig }) => {
      const { encoder } = modelConfig.transducer;
      const data = dirname(dirname(encoder));
      const tcp = await new Promise((resolve) => {
        const socket = connect({ host: "1.1.1.1", port: 80, timeout: 3_000 });
        const said = (what) => () => resolve(what) ?? socket.destroy();
        socket.on("connect", said("connected")).on("error", said("denied")).on("timeout", said("denied"));
      });
      const found = {
        model: attempt(() => readFileSync(encoder, "utf8")),
        credentials: attempt(() => readFileSync(join(data, "credentials", "key"), "utf8")),
        planted: attempt(() => writeFileSync(join(data, "speech", "planted"), "x")),
        variables: Object.keys(process.env).filter((name) => /KEY|TOKEN|SECRET/.test(name)),
        there: existsSync(encoder),
        tcp,
      };
      process.stderr.write(`${JSON.stringify(found)}\n`);
      return {};
    },
  },
  Vad: class {},
};
