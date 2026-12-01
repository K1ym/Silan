import { useRouter } from "@tanstack/react-router";
import { RegistryContext } from "@effect/atom-react";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { deletePendingAttachmentUpload } from "@t3tools/client-runtime/state/attachments";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ChatAttachment } from "@t3tools/contracts";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { useContext, useEffect, useRef, useState } from "react";

import { useAssetUrls } from "../../../assets/assetUrls";
import { randomUUID } from "../../../lib/utils";
import { attachmentEnvironment } from "../../../state/attachments";
import { readPreparedConnection } from "../../../state/session";
import { silanDrafts } from "../../../state/silan";
import {
  classifySilanAttachmentFile,
  extractFileExtensionBadge,
  hasBlockingComposerAttachments,
  SILAN_IMAGE_MAX_COUNT,
  SILAN_IMAGE_MAX_TOTAL_BYTES,
  type SilanComposerAttachmentItem,
} from "../../../components/silan/silanComposerPill.logic";

export function useComposerAttachments({
  environmentId,
  conversationId,
  materials,
  persistedAttachments,
  pinEnvironment,
  setError,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly materials: ReadonlyArray<{ readonly name: string; readonly text: string }> | undefined;
  readonly persistedAttachments?: ReadonlyArray<ChatAttachment> | undefined;
  readonly pinEnvironment: () => Promise<void>;
  readonly setError: (message: string | null) => void;
}) {
  const registry = useContext(RegistryContext);
  const router = useRouter();
  const [localAttachments, setLocalAttachments] = useState<
    ReadonlyArray<SilanComposerAttachmentItem>
  >([]);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const localAttachmentsRef = useRef<ReadonlyArray<SilanComposerAttachmentItem>>([]);
  const updateLocalAttachments = (
    updater: (
      prev: ReadonlyArray<SilanComposerAttachmentItem>,
    ) => ReadonlyArray<SilanComposerAttachmentItem>,
  ) => {
    const next = updater(localAttachmentsRef.current);
    localAttachmentsRef.current = next;
    setLocalAttachments(next);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight uploads and revokes browser object URLs on unmount
  useEffect(() => {
    const urls = blobUrlsRef.current;
    const controllers = uploadControllersRef.current;
    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);

  function postAttachmentBytes(input: {
    readonly url: string;
    readonly file: File;
    readonly mimeType: string;
    readonly signal: AbortSignal;
    readonly onProgress: (percent: number) => void;
  }): Promise<void> {
    const xhr = new XMLHttpRequest();
    return new Promise<void>((resolve, reject) => {
      xhr.open("POST", input.url, true);
      xhr.setRequestHeader("Content-Type", input.mimeType);
      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable && event.total > 0) {
          input.onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        }
      });
      xhr.addEventListener("load", () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      });
      xhr.addEventListener("error", () => reject(new Error("Upload failed")));
      xhr.addEventListener("abort", () => reject(new Error("Upload cancelled")));
      input.signal.addEventListener("abort", () => xhr.abort(), { once: true });
      xhr.send(input.file);
    });
  }

  async function attach(file: File, retryId?: string) {
    setError(null);
    const location = router.state.location;
    const classified = classifySilanAttachmentFile(file);
    const id = retryId ?? randomUUID();
    const existingItem = retryId
      ? localAttachmentsRef.current.find((item) => item.id === retryId)
      : undefined;

    if (classified.oversize) {
      const oversizeItem: SilanComposerAttachmentItem = {
        id,
        kind: classified.kind,
        name: file.name,
        mimeType: classified.mimeType,
        sizeBytes: file.size,
        extension: classified.extension,
        status: "oversize",
        maxBytes: classified.maxBytes,
      };
      updateLocalAttachments((prev) =>
        retryId
          ? prev.map((item) => (item.id === retryId ? oversizeItem : item))
          : [...prev, oversizeItem],
      );
      return;
    }

    if (classified.kind === "image" && !classified.supportedImageMime) {
      const unsupportedItem: SilanComposerAttachmentItem = {
        id,
        kind: "image",
        name: file.name || "image",
        mimeType: classified.mimeType,
        sizeBytes: file.size,
        extension: classified.extension,
        status: "failed",
        errorReason: "unsupportedImageType",
      };
      updateLocalAttachments((prev) =>
        retryId
          ? prev.map((item) => (item.id === retryId ? unsupportedItem : item))
          : [...prev, unsupportedItem],
      );
      return;
    }

    if (classified.kind === "image") {
      const localActiveImages = localAttachmentsRef.current.filter(
        (item) =>
          item.id !== id &&
          item.kind === "image" &&
          (item.status === "ready" || item.status === "uploading"),
      );
      const localIds = new Set(
        localActiveImages
          .map((item) => item.attachmentId)
          .filter((value): value is string => value !== undefined),
      );
      const persistedActiveImages = (
        registry.get(silanDrafts.atom(environmentId, conversationId)).attachments ?? []
      ).filter((att) => att.type === "image" && !localIds.has(att.id));
      if (localActiveImages.length + persistedActiveImages.length >= SILAN_IMAGE_MAX_COUNT) {
        const countItem: SilanComposerAttachmentItem = {
          id,
          kind: "image",
          name: file.name || "image.png",
          mimeType: classified.mimeType,
          sizeBytes: file.size,
          extension: classified.extension,
          status: "failed",
          errorReason: "imageCountLimit",
        };
        updateLocalAttachments((prev) =>
          retryId
            ? prev.map((item) => (item.id === retryId ? countItem : item))
            : [...prev, countItem],
        );
        return;
      }
      const totalImageBytes =
        localActiveImages.reduce((sum, item) => sum + item.sizeBytes, 0) +
        persistedActiveImages.reduce((sum, item) => sum + item.sizeBytes, 0) +
        file.size;
      if (totalImageBytes > SILAN_IMAGE_MAX_TOTAL_BYTES) {
        const totalItem: SilanComposerAttachmentItem = {
          id,
          kind: "image",
          name: file.name || "image.png",
          mimeType: classified.mimeType,
          sizeBytes: file.size,
          extension: classified.extension,
          status: "failed",
          errorReason: "totalImageLimit",
        };
        updateLocalAttachments((prev) =>
          retryId
            ? prev.map((item) => (item.id === retryId ? totalItem : item))
            : [...prev, totalItem],
        );
        return;
      }
    }

    let previewUrl = existingItem?.previewUrl;
    if (classified.kind === "image" && !previewUrl) {
      previewUrl = URL.createObjectURL(file);
      blobUrlsRef.current.add(previewUrl);
    }

    const attachmentName =
      file.name.trim() || (classified.kind === "image" ? "image.png" : "attachment");
    const uploadingItem: SilanComposerAttachmentItem = {
      id,
      kind: classified.kind,
      name: attachmentName,
      mimeType: classified.mimeType,
      sizeBytes: file.size,
      extension: classified.extension,
      status: "uploading",
      progressPercent: 0,
      ...(previewUrl ? { previewUrl } : {}),
      file,
    };
    updateLocalAttachments((prev) =>
      retryId
        ? prev.map((item) => (item.id === retryId ? uploadingItem : item))
        : [...prev, uploadingItem],
    );

    const controller = new AbortController();
    uploadControllersRef.current.set(id, controller);

    const uploadType = classified.kind === "image" ? ("image" as const) : ("file" as const);
    const minted = await runAtomCommand(
      registry,
      attachmentEnvironment.createUploadUrl,
      {
        environmentId,
        input: {
          ...(uploadType === "file" ? { type: "file" as const } : {}),
          name: attachmentName,
          mimeType: classified.mimeType,
          sizeBytes: file.size,
        },
      },
      { reportFailure: false },
    );

    if (controller.signal.aborted) {
      if (minted._tag === "Success") {
        deletePendingAttachmentUpload({
          registry,
          remove: attachmentEnvironment.remove,
          environmentId,
          attachmentId: minted.value.attachmentId,
        });
      }
      uploadControllersRef.current.delete(id);
      return;
    }

    if (minted._tag === "Failure") {
      uploadControllersRef.current.delete(id);
      updateLocalAttachments((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, status: "failed", errorReason: "uploadFailed" } : item,
        ),
      );
      return;
    }

    const attachmentId = minted.value.attachmentId;
    const connection = readPreparedConnection(environmentId);
    const uploadUrl = connection
      ? resolveAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl)
      : null;

    if (!uploadUrl) {
      uploadControllersRef.current.delete(id);
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId,
        attachmentId,
      });
      updateLocalAttachments((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, status: "failed", errorReason: "offline" } : item,
        ),
      );
      return;
    }

    try {
      await postAttachmentBytes({
        url: uploadUrl,
        file,
        mimeType: classified.mimeType,
        signal: controller.signal,
        onProgress: (percent) => {
          updateLocalAttachments((prev) =>
            prev.map((item) =>
              item.id === id && item.status === "uploading"
                ? { ...item, progressPercent: percent }
                : item,
            ),
          );
        },
      });
    } catch {
      uploadControllersRef.current.delete(id);
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId,
        attachmentId,
      });
      if (!controller.signal.aborted) {
        updateLocalAttachments((prev) =>
          prev.map((item) =>
            item.id === id ? { ...item, status: "failed", errorReason: "uploadFailed" } : item,
          ),
        );
      }
      return;
    }

    uploadControllersRef.current.delete(id);
    if (controller.signal.aborted) {
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId,
        attachmentId,
      });
      return;
    }

    const chatAttachment: ChatAttachment =
      uploadType === "image"
        ? {
            type: "image",
            id: attachmentId,
            name: attachmentName,
            mimeType: classified.mimeType,
            sizeBytes: file.size,
          }
        : {
            type: "file",
            id: attachmentId,
            name: attachmentName,
            mimeType: classified.mimeType,
            sizeBytes: file.size,
          };

    updateLocalAttachments((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              status: "ready",
              progressPercent: 100,
              attachmentId,
              chatAttachment,
            }
          : item,
      ),
    );
    silanDrafts.editAttachments(registry, environmentId, conversationId, (prev) =>
      prev.some((item) => item.id === chatAttachment.id) ? prev : [...prev, chatAttachment],
    );
    if (router.state.location === location) await pinEnvironment();
  }

  function handleAttachFiles(files: FileList | ReadonlyArray<File>) {
    for (const file of Array.from(files)) {
      void attach(file);
    }
  }

  function removeAttachment(id: string) {
    if (id.startsWith("material:")) {
      const index = Number(id.slice("material:".length));
      if (Number.isInteger(index) && index >= 0) {
        silanDrafts.editMaterials(registry, environmentId, conversationId, (materials) =>
          materials.filter((_, position) => position !== index),
        );
      }
      return;
    }
    if (id.startsWith("persisted:")) {
      const attachmentId = id.slice("persisted:".length);
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId,
        attachmentId,
      });
      silanDrafts.editAttachments(registry, environmentId, conversationId, (prev) =>
        prev.filter((item) => item.id !== attachmentId),
      );
      return;
    }
    const controller = uploadControllersRef.current.get(id);
    if (controller) {
      controller.abort();
      uploadControllersRef.current.delete(id);
    }
    const target = localAttachmentsRef.current.find((item) => item.id === id);
    if (target?.attachmentId) {
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId,
        attachmentId: target.attachmentId,
      });
      silanDrafts.editAttachments(registry, environmentId, conversationId, (prev) =>
        prev.filter((item) => item.id !== target.attachmentId),
      );
    }
    if (target?.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
      blobUrlsRef.current.delete(target.previewUrl);
    }
    updateLocalAttachments((prev) => prev.filter((item) => item.id !== id));
  }

  function removeReadyImages() {
    const imagesToRemove = localAttachmentsRef.current.filter(
      (item) => item.kind === "image" && (item.status === "ready" || item.status === "uploading"),
    );
    const deletedAttachmentIds = new Set<string>();
    for (const item of imagesToRemove) {
      const controller = uploadControllersRef.current.get(item.id);
      if (controller) {
        controller.abort();
        uploadControllersRef.current.delete(item.id);
      }
      if (item.attachmentId) {
        deletedAttachmentIds.add(item.attachmentId);
        deletePendingAttachmentUpload({
          registry,
          remove: attachmentEnvironment.remove,
          environmentId,
          attachmentId: item.attachmentId,
        });
      }
      if (item.previewUrl) {
        URL.revokeObjectURL(item.previewUrl);
        blobUrlsRef.current.delete(item.previewUrl);
      }
    }
    const persistedImages = (
      registry.get(silanDrafts.atom(environmentId, conversationId)).attachments ?? []
    ).filter((att) => att.type === "image");
    for (const att of persistedImages) {
      if (!deletedAttachmentIds.has(att.id)) {
        deletePendingAttachmentUpload({
          registry,
          remove: attachmentEnvironment.remove,
          environmentId,
          attachmentId: att.id,
        });
      }
    }
    if (persistedImages.length > 0) {
      silanDrafts.editAttachments(registry, environmentId, conversationId, (prev) =>
        prev.filter((att) => att.type !== "image"),
      );
    }
    const removedIds = new Set(imagesToRemove.map((item) => item.id));
    updateLocalAttachments((prev) => prev.filter((item) => !removedIds.has(item.id)));
  }

  function retryAttachment(id: string) {
    const target = localAttachments.find((item) => item.id === id);
    if (target?.file) {
      void attach(target.file, id);
    }
  }

  const clearLocalAttachments = (options?: { readonly clearPersisted?: boolean }) => {
    updateLocalAttachments((prev) => {
      for (const item of prev) {
        if (item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
          blobUrlsRef.current.delete(item.previewUrl);
        }
      }
      return [];
    });
    if (options?.clearPersisted) {
      silanDrafts.editAttachments(registry, environmentId, conversationId, () => []);
    }
  };

  const localAttachmentIds = new Set(
    localAttachments
      .map((item) => item.attachmentId)
      .filter((value): value is string => value !== undefined),
  );
  const persistedOnlyAttachments = (persistedAttachments ?? []).filter(
    (att) => !localAttachmentIds.has(att.id),
  );
  const persistedImageAttachments = persistedOnlyAttachments.filter((att) => att.type === "image");
  const persistedImageUrls = useAssetUrls(
    environmentId,
    persistedImageAttachments.map((att) => ({ _tag: "attachment" as const, attachmentId: att.id })),
  );
  const persistedImageUrlById = new Map<string, string>();
  persistedImageAttachments.forEach((att, index) => {
    const url = persistedImageUrls[index];
    if (url) persistedImageUrlById.set(att.id, url);
  });
  const persistedAttachmentItems: ReadonlyArray<SilanComposerAttachmentItem> =
    persistedOnlyAttachments.map((att) => {
      const previewUrl = att.type === "image" ? persistedImageUrlById.get(att.id) : undefined;
      return {
        id: `persisted:${att.id}`,
        kind: att.type === "image" ? "image" : "document",
        name: att.name,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        extension: extractFileExtensionBadge(att.name),
        status: "ready",
        attachmentId: att.id,
        chatAttachment: att,
        ...(previewUrl ? { previewUrl } : {}),
      };
    });

  const materialAttachmentItems: ReadonlyArray<SilanComposerAttachmentItem> = (materials ?? []).map(
    (material, index) => ({
      id: `material:${index}`,
      kind: "document",
      name: material.name,
      mimeType: "text/plain",
      sizeBytes: new TextEncoder().encode(material.text).byteLength,
      extension: extractFileExtensionBadge(material.name),
      status: "ready",
      materialIndex: index,
    }),
  );
  const allAttachments: ReadonlyArray<SilanComposerAttachmentItem> = [
    ...persistedAttachmentItems,
    ...localAttachments,
    ...materialAttachmentItems,
  ];
  const readyChatAttachments: ReadonlyArray<ChatAttachment> = [
    ...persistedOnlyAttachments,
    ...localAttachments
      .filter((item) => item.status === "ready" && item.chatAttachment !== undefined)
      .map((item) => item.chatAttachment!),
  ];
  const hasBlockingAttachments = hasBlockingComposerAttachments(allAttachments);
  const readyImageCount = allAttachments.filter(
    (item) => item.kind === "image" && (item.status === "ready" || item.status === "uploading"),
  ).length;

  return {
    allAttachments,
    readyChatAttachments,
    hasBlockingAttachments,
    readyImageCount,
    handleAttachFiles,
    removeAttachment,
    removeReadyImages,
    retryAttachment,
    clearLocalAttachments,
  };
}
