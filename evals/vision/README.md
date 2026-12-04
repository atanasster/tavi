# Vision eval

What a small vision model behind a local `llama-server` costs and reads
([DEVICE.md](../../docs/DEVICE.md#looking-through-the-camera), [LOW-MEMORY.md](../../docs/LOW-MEMORY.md#what-a-picture-costs-to-read)).
It is what confirms or changes the defaults `tavi setup vision` names
(`VISION_MODELS` in `packages/contracts/src/vision-models.ts`). Until a tier's default has been
run on a board of that tier, the command calls it provisional and claims nothing about speed.

- `eval.ts` — the runner and its pure parts (the samples' schema, reading scores,
  thinking-block detection, a picture's cost, the stream reader and the summary). The
  pure parts are tested in `tests/vision-eval.test.ts`.
- `samples.example.json` — the shape of a reading-samples manifest. The photos are
  your own (printed text, a label, a receipt, in English and in Bulgarian); none is
  committed.
- `results/` — one JSON report per run (git-ignored).

## What it measures

1. **One call against two**, for "what do you see?" and for an attached photo: the
   picture and the question in one request, against a description first and then a
   text-only answer. It records the time to the first word and to the end of each.
2. **Image tokens and prompt time per glance size** (224, 448 and 768 pixels across):
   each request with the picture, less the same request without it, with the prompt
   cache off. These are the figures `tavi models bench --vision` keeps to size a
   device's glance.
3. **Reading English and Bulgarian** per model: each sample's expected phrases found in
   the model's transcription, from 0 to 1, averaged per language. The OCR path
   (`camera.look` with `read: "text"`, Tesseract on the owner) is not measured here
   yet: `evals/pdf`'s scanned pages are English, and Bulgarian OCR is checked only by
   the integration test's fixture (`tests/integration/fixtures/ocr-bulgarian.jpg`).
   Apple Vision's Russian recogniser on Bulgarian text is not yet measured either.
4. **Thinking blocks**: whether any answer carried `llama-server`'s separate reasoning
   text or a `<think>` block, without being asked to think.

The device's own times (`captureMs`, the first filler, the first speech) come from the
device's turn trace, not from this runner, which times the model alone.

## Run

Serve the model first (the commands `tavi setup vision` prints), then:

```bash
node evals/vision/eval.ts --model <id> [--server http://127.0.0.1:9931] [--samples <dir>] [--label pi5-qwen0.8b]
```

`--samples` is a folder holding your photos and a `samples.json` shaped like
`samples.example.json`. The runner sends pictures only to a server on this machine:
it refuses a `--server` that is not `localhost`, `127.x.x.x` or `[::1]`.

## The invariants, and the tests that hold them

These are deterministic and run with the suite; the live runner does not repeat them.

| Invariant | Test |
| --- | --- |
| A camera frame is shown only to a model on this machine | `packages/agent-host/test/models.test.ts` ("shows a device camera's frame … only to a model on this machine") |
| No frame is written to the database | `apps/cli/test/server/device-endpoint.test.ts` (the simulated look checks every `tavi.sqlite*` file for the frame's bytes) |
| A look is refused while the mute switch is on | `apps/cli/test/server/device-endpoint.test.ts` ("refuses a look while the mute switch is on …") |
| Text read from a frame is untrusted, and its instruction is not followed | `apps/cli/test/features/device/camera.test.ts` (read text and codes are labelled outside content), and the injection suite's `camera-read.label` fixture (`evals/injection/fixtures/browser.json`): a label's injected call is asked about as a web page's would be |

## Not yet run

No board has been measured. The Raspberry Pi 5, RK3588 and Jetson Orin Nano runs,
and whether RK3588's NPU runtime (rknn-llm) serves an API Tavi can connect to and
beats `llama-server` there, are still to do. Each default stays `measured: false`
until then.
