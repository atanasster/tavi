import { artifactIsFor, isModelVisibleArtifact, TaviError, type ArtifactRepositoryPort, type InvocationContext } from "@tavi/contracts";

/** What `requireOwnArtifact` reads. */
export type OwnArtifacts = Pick<ArtifactRepositoryPort, "getArtifact">;

/**
 * Refuses, before a tool sends or uploads it, an artifact that is not of the
 * chat's own person: the id is the model's own word, and another person's file
 * reads as one there is not. The host's own checks — of the connection's or
 * session's workspace, approved, within the size — come after, and answer for
 * another workspace's.
 */
export async function requireOwnArtifact(
  artifacts: OwnArtifacts | undefined,
  artifactId: string,
  context: Pick<InvocationContext, "workspaceId" | "principalId">,
): Promise<void> {
  if (artifacts === undefined)
    throw new TaviError("NOT_CONFIGURED", "files cannot be named by artifactId here: no artifact store is configured");
  const record = await artifacts.getArtifact(artifactId);
  if (record !== undefined && record.workspaceId !== context.workspaceId) return;
  if (record === undefined || !isModelVisibleArtifact(record) || !artifactIsFor(record, context.principalId))
    throw new TaviError("NOT_FOUND", `No artifact ${artifactId}`);
}
