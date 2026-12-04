/**
 * The small vision-language models `tavi setup vision` names, one per tier of memory, each a GGUF model and its
 * projector that `llama-server` serves. Every one is under a permissive licence; a model with any other licence is
 * the person's own choice and is never named here. Each file is pinned by its size and SHA-256, as Hugging Face
 * publishes them, so a download is checked before it is used.
 *
 * `measured` stays false until a tier's default has been run on a board of that tier with `evals/vision`: until then
 * the command says the choice is provisional, and makes no claim about how fast it reads.
 */

/** The tiers, by the machine's memory. */
export const VISION_TIERS = ["2gb", "4gb", "8gb", "16gb"] as const;
export type VisionTier = (typeof VISION_TIERS)[number];

export interface VisionModelFile {
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface VisionModelChoice {
  readonly tier: VisionTier;
  /** The model as a person names it. */
  readonly label: string;
  /** The Hugging Face repository the files come from. */
  readonly repository: string;
  readonly licence: "Apache-2.0" | "MIT";
  readonly model: VisionModelFile;
  /** The projector; a Q8 one where the repository has it, about half an F16's size. */
  readonly projector: VisionModelFile;
  /** Whether it writes a thinking block by default, where its model card says; `evals/vision` confirms it. */
  readonly thinks?: boolean;
  /** Whether the choice was confirmed by a run on a board of its tier. */
  readonly measured: boolean;
}

/** The least memory, in GiB, each tier needs: below the 4 GB tier's is the 2 GB tier. */
export const VISION_TIER_MIN_GIB: Readonly<Record<VisionTier, number>> = { "2gb": 0, "4gb": 3, "8gb": 6, "16gb": 12 };

export const VISION_MODELS: Readonly<Record<VisionTier, VisionModelChoice>> = {
  "2gb": {
    tier: "2gb",
    label: "Qwen3.5 0.8B",
    repository: "ggml-org/Qwen3.5-0.8B-GGUF",
    licence: "Apache-2.0",
    model: {
      name: "Qwen3.5-0.8B-Q4_0.gguf",
      bytes: 563_036_064,
      sha256: "57d1997790d1744fba5b40a7317df71ea5e2acee28c47e78f0cce39c0703f8cf",
    },
    projector: {
      name: "mmproj-Qwen3.5-0.8B-Q8_0.gguf",
      bytes: 115_923_616,
      sha256: "6c956be1be0cedf25f0c0452c0ec3d084608a5207ffca064f28ced88ace4d84d",
    },
    measured: false,
  },
  "4gb": {
    tier: "4gb",
    label: "Qwen3.5 2B",
    repository: "unsloth/Qwen3.5-2B-GGUF",
    licence: "Apache-2.0",
    model: {
      name: "Qwen3.5-2B-Q4_K_M.gguf",
      bytes: 1_280_835_840,
      sha256: "aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223",
    },
    // This repository has no Q8 projector: F16 is its smallest.
    projector: {
      name: "mmproj-F16.gguf",
      bytes: 668_227_264,
      sha256: "7035e9cb8d7c6a9681d07eef9a364783e86ea4cd73faab2eabb4f43a101830c7",
    },
    thinks: false,
    measured: false,
  },
  "8gb": {
    tier: "8gb",
    label: "Gemma 4 E2B",
    repository: "ggml-org/gemma-4-E2B-it-GGUF",
    licence: "Apache-2.0",
    model: {
      name: "gemma-4-E2B-it-Q4_0.gguf",
      bytes: 2_841_481_184,
      sha256: "8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52",
    },
    projector: {
      name: "mmproj-gemma-4-E2B-it-Q8_0.gguf",
      bytes: 557_368_096,
      sha256: "042cc2561806cd3b5cb5efb25cab76911e3100c43cc09d854904f921924b1429",
    },
    measured: false,
  },
  "16gb": {
    tier: "16gb",
    label: "Qwen3.5 4B",
    repository: "ggml-org/Qwen3.5-4B-GGUF",
    licence: "Apache-2.0",
    model: {
      name: "Qwen3.5-4B-Q4_K_M.gguf",
      bytes: 3_032_091_584,
      sha256: "217002fa8008ef4fc6d548353a3aebef055a96e6ff8e0e2c0953ef8254a89c14",
    },
    projector: {
      name: "mmproj-Qwen3.5-4B-Q8_0.gguf",
      bytes: 366_894_560,
      sha256: "5a5ba634d46f9888599963bfc52194eadf099e1efdbee46d71957d911cf62654",
    },
    measured: false,
  },
};

/** The tier a machine with `totalBytes` of memory is in. */
export function visionTierOf(totalBytes: number): VisionTier {
  const gib = totalBytes / 1024 ** 3;
  let tier: VisionTier = "2gb";
  for (const candidate of VISION_TIERS) if (gib >= VISION_TIER_MIN_GIB[candidate]) tier = candidate;
  return tier;
}

/** Where a file of `choice` is downloaded from. */
export const visionFileUrl = (choice: VisionModelChoice, file: VisionModelFile): string =>
  `https://huggingface.co/${choice.repository}/resolve/main/${file.name}`;
