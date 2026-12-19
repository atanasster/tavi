import {
  MAX_FIRST_CALLS,
  MAX_PROMPT_ATTACHMENTS,
  TaviError,
  UPLOAD_CONTENT_TYPES,
  untrustedLabel,
  type ArtifactRepositoryPort,
  type FirstCall,
  type InboundBlock,
} from "@tavi/contracts";
import { attachmentLine } from "@tavi/runtime";

import { ATTACHMENT_HEADING } from "../channels/inbound-turn.js";

/**
 * The attachments a web UI message names:
 * uploaded PDFs, photos, videos, GIFs and audio files of its workspace, each as the line a channel
 * attachment leaves in the prompt. Only what `artifacts upload` kept is named:
 * an approved, model-visible, untrusted file of a type it takes, labelled
 * `attachment`. Any other id is the same `NOT_FOUND`.
 */
export interface NamedAttachment {
  readonly artifactId: string;
  readonly filename?: string;
  readonly line: string;
}

export async function namedAttachments(
  artifacts: Pick<ArtifactRepositoryPort, "getArtifact">,
  workspaceId: string,
  ids: readonly string[] | undefined,
): Promise<readonly NamedAttachment[]> {
  if (ids === undefined || ids.length === 0) return [];
  if (new Set(ids).size !== ids.length || ids.length > MAX_PROMPT_ATTACHMENTS)
    throw new TaviError("INVALID_INPUT", `A message names up to ${MAX_PROMPT_ATTACHMENTS} attachments, each once`);
  const named: NamedAttachment[] = [];
  for (const artifactId of ids) {
    const record = await artifacts.getArtifact(artifactId);
    const kept =
      record !== undefined &&
      record.workspaceId === workspaceId &&
      (UPLOAD_CONTENT_TYPES as readonly string[]).includes(record.contentType) &&
      record.reviewState === "approved" &&
      record.purpose === undefined &&
      record.untrusted === true &&
      record.label?.sources.includes("attachment") === true;
    if (!kept)
      throw new TaviError("NOT_FOUND", `attachment ${artifactId} is not an uploaded file of workspace ${workspaceId}; attach it again`);
    named.push({
      artifactId,
      ...(record.fileName === undefined ? {} : { filename: record.fileName }),
      line: attachmentLine(record.fileName, record.contentType, record.byteSize, artifactId),
    });
  }
  return named;
}

/** `named`'s lines, as the message quotes them: "" for none. */
export const attachmentText = (named: readonly NamedAttachment[]): string => named.map((entry) => entry.line).join("\n\n");

/** `named` as one quoted block of a new chat's first turn, labelled `attachment` for `principal`. */
export function attachmentBlock(named: readonly NamedAttachment[], principal: string): InboundBlock | undefined {
  if (named.length === 0) return undefined;
  return {
    text: attachmentText(named),
    heading: ATTACHMENT_HEADING,
    label: untrustedLabel("attachment", { principal }),
    files: named.map((entry) => entry.filename ?? entry.artifactId),
  };
}

/** What a model reads as a picture: an uploaded photo of one of these types is looked at before the turn's first model step. */
const PHOTO_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * `artifacts.view_image` calls for a message's photos, run before its turn's first model step
 * (`AdmitInput.firstCalls`), so the first model call already sees them: the first `MAX_FIRST_CALLS` photos of the
 * workspace's, in the order named. A chat whose model reads no images is handed a description of each, or told why
 * there is none (`artifacts.view_image`'s describer). The rest stay listed in the prompt for the model to look at.
 */
export async function photoFirstCalls(
  artifacts: Pick<ArtifactRepositoryPort, "getArtifact">,
  workspaceId: string,
  ids: readonly string[] | undefined,
): Promise<readonly FirstCall[]> {
  const photos: string[] = [];
  for (const artifactId of ids ?? []) {
    if (photos.length >= MAX_FIRST_CALLS) break;
    const record = await artifacts.getArtifact(artifactId);
    if (record?.workspaceId === workspaceId && PHOTO_TYPES.has(record.contentType)) photos.push(artifactId);
  }
  if (photos.length === 0) return [];
  return photos.map((artifactId) => ({ tool: "artifacts.view_image", input: { artifactId } }));
}
