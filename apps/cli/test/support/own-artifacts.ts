import type { OwnArtifacts } from "../../src/features/artifacts/own.js";

/** A store that has every artifact asked for, whose person is not known: for a tool whose send is what is tested. */
export const EVERY_ARTIFACT: OwnArtifacts = {
  getArtifact: async (artifactId) => ({
    artifactId,
    workspaceId: "default",
    contentType: "application/pdf",
    byteSize: 1,
    sha256: "0".repeat(64),
    runId: null,
    relativePath: artifactId,
    reviewState: "approved",
    reviewedBy: null,
    reviewedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  }),
};
