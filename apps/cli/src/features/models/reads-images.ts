import { IMAGE_CATALOG_CAPABILITY, type ModelCatalogEntry, type ModelTarget } from "@tavi/contracts";
import { modelReadsImages } from "@tavi/agent-host/models";

/**
 * Whether a model reads images: by its name (`modelReadsImages`), or because its endpoint said so when it was
 * discovered (`IMAGE_CATALOG_CAPABILITY`: a listing's input modalities, `llama-server`'s loaded projector).
 */
export async function readsImagesOf(
  catalog: { readonly listCatalog: (connectionId: string) => readonly ModelCatalogEntry[] | Promise<readonly ModelCatalogEntry[]> },
  target: ModelTarget,
): Promise<boolean> {
  if (modelReadsImages(target.model)) return true;
  return (await catalog.listCatalog(target.connectionId)).some(
    (entry) => entry.modelId === target.model && entry.capabilities.includes(IMAGE_CATALOG_CAPABILITY),
  );
}
