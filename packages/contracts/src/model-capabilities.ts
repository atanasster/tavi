import { IMAGE_CATALOG_CAPABILITY, modelReadsImages } from "./models-config.js";
import { isEmbeddingModel } from "./onboarding-advice.js";

/** A model as a connection's catalog lists it: its id and the capabilities its endpoint said or a test proved. */
export interface CatalogedModel {
  readonly modelId: string;
  readonly capabilities: readonly string[];
}

/**
 * Whether a model reads images: by its name (`modelReadsImages`), or because its endpoint said so when it was
 * discovered (`IMAGE_CATALOG_CAPABILITY`: a listing's input modalities, `llama-server`'s loaded projector). The one
 * rule the owner, `tavi models set-role` and the web UI's role dialogs choose by.
 */
export function catalogedModelReadsImages(model: CatalogedModel): boolean {
  return modelReadsImages(model.modelId) || model.capabilities.includes(IMAGE_CATALOG_CAPABILITY);
}

/** Whether a model makes embeddings: by its name, or a test that embedded. The same one rule, for the embedding role. */
export function catalogedModelEmbeds(model: CatalogedModel): boolean {
  return isEmbeddingModel(model.modelId) || model.capabilities.includes("embedding");
}
