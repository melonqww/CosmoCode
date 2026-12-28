import { CloseIcon } from "../ui/CloseIcon";
import { useEffect, useState } from "react";
import { t } from "../../i18n";
import { fileGlyph, formatSize } from "../../lib/workspaceHelpers";
import type { Attachment } from "../../types/workspace";

export function PendingAttachment({
  file,
  onOpen,
  onRemove,
}: {
  file: File;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const nextUrl = URL.createObjectURL(file);
    setUrl(nextUrl);
    return () => URL.revokeObjectURL(nextUrl);
  }, [file]);
  return (
    <div className="attachment-item pending-attachment">
      <button
        className="attachment-open"
        onClick={onOpen}
        data-tooltip={t("Открыть {{value0}}", { value0: file.name })}
      >
        {file.type.startsWith("image/") && url ? (
          <img src={url} alt={file.name} />
        ) : file.type.startsWith("video/")&&url?<video src={url} muted preload="metadata" style={{width:48,height:36,objectFit:"cover"}}/>: (
          <span className="attachment-glyph">{fileGlyph(file)}</span>
        )}
        <span className="attachment-caption">
          <strong>{file.name}</strong>
          <small>{formatSize(file.size)}</small>
        </span>
      </button>
      <button
        className="attachment-remove"
        onClick={onRemove}
        aria-label={t("Убрать {{value0}}", { value0: file.name })}
      >
        <CloseIcon size={15} />
      </button>
    </div>
  );
}

export function AttachmentCard({ attachment, onOpen }: { attachment: Attachment; onOpen: () => void }) {
  if(attachment.type.startsWith("video/"))return <div className="attachment-video-player"><video controls preload="metadata" src={attachment.dataUrl} style={{maxWidth:"100%",width:230,maxHeight:150}}/><button type="button" className="attachment-card" onClick={onOpen}><span className="attachment-caption"><strong>{attachment.name}</strong><small>{formatSize(attachment.size)}{attachment.videoDuration?(" · "+attachment.videoDuration.toFixed(1)+"s"):""}</small></span></button></div>;
  return (
    <button
      className="attachment-card"
      onClick={onOpen}
      data-tooltip={t("Открыть {{value0}}", { value0: attachment.name })}
    >
      {attachment.type.startsWith("image/") ? (
        <img src={attachment.dataUrl} alt={attachment.name} />
      ) : attachment.type.startsWith("video/")?<video src={attachment.dataUrl} muted preload="metadata" style={{width:48,height:36,objectFit:"cover"}}/>: (
        <span className="attachment-glyph">{fileGlyph(attachment)}</span>
      )}
      <span className="attachment-caption">
        <strong>{attachment.name}</strong>
        <small>
          {formatSize(attachment.size)}
          {attachment.documentInfo
            ? attachment.documentInfo.truncated
              ? t(" · Прочитано частично")
              : t(" · Готов к чтению")
            : ""}
        </small>
      </span>
    </button>
  );
}
