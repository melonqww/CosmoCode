import {VideoPreview} from "./chat/VideoGallery";
import type {VideoRecord} from "../lib/video";
import {AudioPreview} from "./chat/AudioGallery";
import type {AudioRecord} from "../lib/audio";
import { ImageViewer } from "./chat/ImageViewer";
import type { GeneratedImageRecord } from "../lib/imageGeneration";
import { CloseIcon } from "./ui/CloseIcon";
import { RecordDeleteDialog } from "./RecordDeleteDialog";
import { LibraryRichField, type RichFormatter } from "./LibraryRichField";
import { sanitizeNoteHtml, plainNoteHtml } from "../lib/personalNotes";
import { PinnedStarIcon } from "./ui/Icons";
import { LibraryArchiveEditor, LibraryArchiveView, type LibraryArchive } from "./LibraryArchives";
import { FolderNavigation, folderBreadcrumbs } from "./FolderNavigation";
import { LibraryFolders, LibraryFolderIcon, LibraryPinIcon, type LibraryFolder } from "./LibraryFolders";
import { save } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { locale } from "../i18n";
import type { AgentEvent } from "../lib/chatLifecycle";
import { attachmentError } from "../lib/attachmentPolicy";
import { useFileDrop } from "../lib/fileDrop";
import { NoteChoice } from "./PersonalNotes";
import "./DocumentLibrary.css";

type Chat = {
  id: string;
  title: string;
  messages: {
    id?: string;
    checkpointId?: string;
    sentAt?: number;
    attachments?: { name: string; size: number; dataUrl: string }[];
    activity?: AgentEvent[];
  }[];
};
type LibraryFile = {
  video?: VideoRecord;
  audio?: AudioRecord;
  image?: GeneratedImageRecord;
  id: string;
  name: string;
  size: number;
  date: number;
  origin: "model" | "user";
  groupId: string;
  chat?: { id: string; title: string };
  documentId?: string;
  uploadId?: string;
  dataUrl?: string;
  historyRef?: { chatId: string; messageId: string; attachmentIndex: number };
};
type Upload = { id: string; name: string; size: number; date: number };
type LibraryState = {
  groups: Record<
    string,
    {
      title: string;
      text: string;
      titleHtml?: string;
      textHtml?: string;
      origin?: "model" | "user";
      chat?: { id: string; title: string };
      date?: number;
      folderId?: string | null;
      linkedFolderIds?: string[];
      pinned?: boolean;
      archives?: LibraryArchive[];
      standalone?: boolean;
      deleted?: boolean;
    }
  >;
  folders: LibraryFolder[];
  hidden: string[];
  uploadGroups: Record<string, string>;
};
type Group = {
  id: string;
  date: number;
  origin: "model" | "user";
  chat?: { id: string; title: string };
  files: LibraryFile[];
  title: string;
  text: string;
  titleHtml?: string;
  textHtml?: string;
  folderId?: string | null;
  linkedFolderIds: string[];
  archives: LibraryArchive[];
  pinned?: boolean;
};
type Draft = {
  group: Group;
  title: string;
  text: string;
  titleHtml?: string;
  textHtml?: string;
  removed: string[];
  pending: { id: string; file: File; replaceId?: string }[];
  archives: LibraryArchive[];
  isNew?: boolean;
  folderId: string | null;
  linkedFolderIds: string[];
};
function ActionIcon({ kind }: { kind: "save" | "edit" | "delete" | "add" }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {kind === "save" ? (
        <>
          <path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" />
        </>
      ) : kind === "edit" ? (
        <>
          <path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" />
        </>
      ) : kind === "delete" ? (
        <>
          <path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7" />
        </>
      ) : (
        <path d="M12 5v14M5 12h14" />
      )}
    </svg>
  );
}
function FileIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
      <path d="M14 3v5h5M8 13h8M8 17h5" />
    </svg>
  );
}
function category(name: string) {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  return /^(png|jpg|jpeg|webp|gif|bmp|svg)$/.test(extension)
    ? "images"
    : /^(wav|mp3|ogg|opus|flac|m4a|aac|webm)$/.test(extension) ? "audio" : /^(pdf|docx|pptx|xlsx|csv|tsv)$/.test(extension)
      ? "documents"
      : "text";
}
function dataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function DocumentLibrary({
  chats,
  onChat,
  historyReady = true,
}: {
  chats: Chat[];
  onChat: (id: string) => void;
  historyReady?: boolean;
}) {
  const { t } = useTranslation();
  const [storedVideo,setStoredVideo]=useState<VideoRecord[]>([]),[videoViewer,setVideoViewer]=useState<VideoRecord|null>(null);
  useEffect(()=>{let alive=true;const refresh=()=>void invoke<VideoRecord[]>("list_stored_video").then(rows=>{if(alive)setStoredVideo(Array.isArray(rows)?rows:[])}).catch(()=>{});refresh();window.addEventListener("stored-video-changed",refresh);return()=>{alive=false;window.removeEventListener("stored-video-changed",refresh)}},[]);
  const [storedAudio,setStoredAudio]=useState<AudioRecord[]>([]),[audioViewer,setAudioViewer]=useState<AudioRecord|null>(null),[audioError,setAudioError]=useState("");
  useEffect(()=>{let alive=true,epoch=0;const refresh=()=>{const seq=++epoch;void invoke<AudioRecord[]>("list_stored_audio").then(value=>{if(alive&&seq===epoch){setStoredAudio(Array.isArray(value)?value:[]);setAudioError("");}}).catch(()=>{if(alive&&seq===epoch)setAudioError(t("Не удалось открыть библиотеку файлов."));});};refresh();window.addEventListener("stored-audio-changed",refresh);return()=>{alive=false;window.removeEventListener("stored-audio-changed",refresh);};},[]);
  const [storedImages,setStoredImages]=useState<GeneratedImageRecord[]>([]),[imageViewer,setImageViewer]=useState<GeneratedImageRecord|null>(null);
  useEffect(()=>{const refresh=()=>{void invoke<GeneratedImageRecord[]>("list_stored_images").then(setStoredImages).catch(()=>setError(t("Не удалось открыть библиотеку файлов.")));};refresh();window.addEventListener("stored-images-changed",refresh);return()=>window.removeEventListener("stored-images-changed",refresh);},[]);
  const [historyFiles, setHistoryFiles] = useState<LibraryFile[]>([]);
  const [uploads, setUploads] = useState<Upload[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false),
    [query, setQuery] = useState(""),
    [origin, setOrigin] = useState("all"),
    [kind, setKind] = useState("all"),
    [order, setOrder] = useState("new");
  const [visibleCount, setVisibleCount] = useState(40);
  const filterButton = useRef<HTMLButtonElement>(null),
    uploadLock = useRef(false);
  const [state, setState] = useState<LibraryState>({ groups: {}, folders: [], hidden: [], uploadGroups: {} }),
    [ready, setReady] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null),
    [deleting, setDeleting] = useState<Group | null>(null);

  const [navigation, setNavigation] = useState<{ items: (string | null)[]; index: number }>({
    items: [null],
    index: 0,
  });
  const selectedFolder = navigation.items[navigation.index] ?? null;
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  function navigate(folderId: string | null) {
    if (folderId !== null && !state.folders.some((folder) => folder.id === folderId)) {
      setError(t("Папка была удалена."));
      return;
    }
    reset();
    setNavigation((current) => {
      if (current.items[current.index] === folderId) return current;
      const items = [...current.items.slice(0, current.index + 1), folderId].slice(-100);
      return { items, index: items.length - 1 };
    });
    setVisibleCount(40);
    feed.current?.scrollTo({ top: 0 });
  }
  function stepNavigation(direction: number) {
    reset();
    setNavigation((current) => ({
      ...current,
      index: Math.max(0, Math.min(current.items.length - 1, current.index + direction)),
    }));
    setVisibleCount(40);
    feed.current?.scrollTo({ top: 0 });
  }
  async function mutate(next: LibraryState) {
    if (uploadLock.current) throw Error(t("Дождитесь сохранения."));
    uploadLock.current = true;
    setBusy(true);
    try {
      await persist(next);
    } finally {
      uploadLock.current = false;
      setBusy(false);
    }
  }
  async function saveFolder(folder: LibraryFolder) {
    const isNew = !state.folders.some((item) => item.id === folder.id);
    await mutate({ ...state, folders: [...state.folders.filter((item) => item.id !== folder.id), folder] });
    if (isNew) {
      reset();
      setNavigation((current) => {
        const items = [...current.items.slice(0, current.index + 1), folder.id].slice(-100);
        return { items, index: items.length - 1 };
      });
    }
  }
  async function pinFolder(id: string) {
    await mutate({
      ...state,
      folders: state.folders.map((folder) =>
        folder.id === id ? { ...folder, pinned: !folder.pinned } : folder,
      ),
    });
  }
  async function deleteFolder(id: string) {
    const removed = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const folder of state.folders)
        if (folder.parentId && removed.has(folder.parentId) && !removed.has(folder.id)) {
          removed.add(folder.id);
          changed = true;
        }
    }
    await mutate({
      ...state,
      folders: state.folders.filter((folder) => !removed.has(folder.id)),
      groups: Object.fromEntries(
        Object.entries(state.groups).map(([groupId, meta]) => [
          groupId,
          {
            ...meta,
            folderId: meta.folderId && removed.has(meta.folderId) ? null : meta.folderId,
            linkedFolderIds: (meta.linkedFolderIds ?? []).filter((folderId) => !removed.has(folderId)),
          },
        ]),
      ),
    });
    setNavigation((current) => ({
      ...current,
      items: current.items.map((item) => (item && removed.has(item) ? null : item)),
    }));
  }
  async function pinGroup(group: Group) {
    try {
      await mutate({
        ...state,
        groups: {
          ...state.groups,
          [group.id]: {
            ...state.groups[group.id],
            title: group.title,
            text: group.text,
            origin: group.origin,
            chat: group.chat,
            date: group.date,
            pinned: !group.pinned,
          },
        },
      });
    } catch (reason) {
      setError(String(reason));
    }
  }
  const folderOptions = useMemo(() => {
    const rows: { value: string; label: string }[] = [];
    const seen = new Set<string>();
    function walk(parent: string | null, path = "") {
      for (const folder of state.folders.filter((item) => item.parentId === parent)) {
        if (seen.has(folder.id)) continue;
        seen.add(folder.id);
        const label = path ? path + " / " + folder.name : folder.name;
        rows.push({ value: folder.id, label });
        walk(folder.id, label);
      }
    }
    walk(null);
    return rows;
  }, [state.folders]);

  const activeRichFormat = useRef<RichFormatter | null>(null);
  const editInput = useRef<HTMLInputElement>(null),
    replacement = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!historyReady) return;
    let alive = true;
    void Promise.all([
      invoke<Upload[]>("list_library_uploads"),
      invoke<LibraryState>("load_library_state"),
      invoke<LibraryFile[]>("list_history_library_files"),
    ])
      .then(([files, saved, history]) => {
        if (alive) {
          setHistoryFiles(history);
          setUploads(files);
          setState({
            groups: Object.fromEntries(
              Object.entries(saved.groups ?? {}).map(([id, group]) => [
                id,
                {
                  ...group,
                  title: (group.title ?? "").slice(0, 100),
                  text: (group.text ?? "").slice(0, 350),
                },
              ]),
            ),
            folders: saved.folders ?? [],
            hidden: saved.hidden ?? [],
            uploadGroups: saved.uploadGroups ?? {},
          });
          setReady(true);
        }
      })
      .catch((reason) => {
        if (alive) setError(t("Не удалось открыть библиотеку файлов.") + " " + String(reason));
      });
    return () => {
      alive = false;
    };
  }, [historyReady]);
  useEffect(() => setVisibleCount(40), [query, origin, kind, order]);
  const uploadedImages=useMemo<GeneratedImageRecord[]>(()=>uploads.filter(f=>/\.(png|jpe?g|webp|gif)$/i.test(f.name)).map(f=>({id:"upload-"+f.id,path:"library-upload:"+f.id,mimeType:/\.jpe?g$/i.test(f.name)?"image/jpeg":/\.webp$/i.test(f.name)?"image/webp":/\.gif$/i.test(f.name)?"image/gif":"image/png",format:f.name.split(".").pop()?.toUpperCase()??"PNG",model:"",prompt:f.name,createdAt:f.date,bytes:f.size})),[uploads]);
  const allImages=useMemo(()=>[...storedImages,...uploadedImages],[storedImages,uploadedImages]);
  const groups = useMemo(() => {
    const result: LibraryFile[] = [...storedVideo.map(video=>({video,id:"video-"+video.path,name:video.path.split("/").pop()??video.id,size:video.bytes,date:video.createdAt,origin:"model" as const,groupId:"video-"+video.path})),...storedAudio.map(audio=>({audio,id:"audio-"+audio.path,name:audio.path.split("/").pop()??audio.id,size:audio.bytes,date:audio.createdAt,origin:"model" as const,groupId:"audio-"+audio.path})),...historyFiles,...storedImages.map(image=>({image,id:"image-"+image.path,name:image.path.split("/").pop()??image.id,size:image.bytes??0,date:image.createdAt,origin:(image.editedByUser||image.userProvided)?"user" as const:"model" as const,groupId:"image-"+(image.originalPath??image.path)}))];
    let previous: Upload | undefined;
    let legacyGroup = "";
    for (const file of [...uploads].sort((a, b) => a.date - b.date)) {
      if (!previous || file.date - previous.date > 60000) legacyGroup = "legacy-" + file.id;
      previous = file;
      result.push({
        ...file,
        id: "upload-" + file.id,
        uploadId: file.id,
        image: uploadedImages.find(i=>i.path==="library-upload:"+file.id),
        origin: "user",
        groupId: state.uploadGroups[file.id] ?? legacyGroup,
      });
    }
    const seen = new Set<string>();
    for (const chat of chats)
      for (const [index, message] of chat.messages.entries()) {
        const source = { id: chat.id, title: chat.title };
        const messageKey = message.id ?? String(index);
        for (const [position, file] of (message.attachments ?? []).entries())
          result.push({
            ...file,
            id: chat.id + "-" + messageKey + "-" + position,
            date: message.sentAt ?? 0,
            chat: source,
            origin: "user",
            groupId: "chat-user-" + chat.id + "-" + messageKey,
          });
        for (const event of message.activity ?? []) {
          const file = event.artifact;
          if (!file || seen.has(file.id)) continue;
          seen.add(file.id);
          result.push({
            ...file,
            date: file.createdAt || message.sentAt || 0,
            chat: source,
            documentId: file.id,
            origin: "model",
            groupId: "chat-model-" + chat.id + "-" + (file.requestId ?? message.checkpointId ?? messageKey),
          });
        }
      }
    const hidden = new Set(state.hidden),
      map = new Map<string, Group>();
    for (const file of new Map(result.map((file) => [file.id, file])).values()) {
      if (hidden.has(file.id) || state.groups[file.groupId]?.deleted) continue;
      let group = map.get(file.groupId);
      if (!group) {
        group = {
          id: file.groupId,
          date: file.date,
          origin: file.origin,
          chat: file.chat,
          files: [],
          title: (state.groups[file.groupId]?.title ?? "").slice(0, 100),
          text: (state.groups[file.groupId]?.text ?? "").slice(0, 350),
          linkedFolderIds: [],
          archives: [],
        };
        map.set(file.groupId, group);
      }
      group.files.push(file);
      group.date = Math.min(group.date, file.date);
      if (file.chat) {
        group.chat = file.chat;
        group.origin = file.origin;
      }
    }
    for (const [id, meta] of Object.entries(state.groups))
      if (meta.standalone && !meta.deleted && !map.has(id))
        map.set(id, {
          id,
          date: meta.date ?? 0,
          origin: meta.origin ?? "user",
          chat: meta.chat,
          files: [],
          title: meta.title,
          text: meta.text,
          linkedFolderIds: [],
          archives: [],
        });
    for (const group of map.values()) {
      const saved = state.groups[group.id];
      if (saved?.origin) group.origin = saved.origin;
      if (saved?.chat) group.chat = saved.chat;
      if (saved?.date !== undefined) group.date = saved.date;
      group.folderId = saved?.folderId ?? null;
      group.linkedFolderIds = (saved?.linkedFolderIds ?? []).filter((id) =>
        state.folders.some((folder) => folder.id === id),
      );
      group.pinned = saved?.pinned;
      group.titleHtml = saved?.titleHtml;
      group.textHtml = saved?.textHtml;
      group.archives = (saved?.archives ?? []).map((archive) => ({
        ...archive,
        fileIds: archive.fileIds.filter((id) => group.files.some((file) => file.id === id)),
      }));
    }
    return [...map.values()];
  }, [chats, uploads, state, historyFiles, storedImages, uploadedImages,storedAudio,storedVideo]);
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return groups
      .filter(
        (group) =>
          (selectedFolder === null || group.folderId === selectedFolder) &&
          (!pinnedOnly || group.pinned) &&
          (origin === "all" || group.origin === origin) &&
          (kind === "all" || group.files.some((file) => (file.video?"video":category(file.name)) === kind)) &&
          (!term ||
            [group.title, group.text, group.chat?.title ?? "", ...group.files.map((file) => file.name)]
              .join(" ")
              .toLocaleLowerCase()
              .includes(term)),
      )
      .sort(
        (a, b) =>
          Number(!!b.pinned) - Number(!!a.pinned) ||
          (order === "old" ? a.date - b.date : b.date - a.date) ||
          a.id.localeCompare(b.id),
      );
  }, [groups, query, origin, kind, order, selectedFolder, pinnedOnly]);
  const hasFilters =
    selectedFolder !== null ||
    pinnedOnly ||
    !!query.trim() ||
    origin !== "all" ||
    kind !== "all" ||
    order !== "new";
  function reset() {
    setQuery("");
    setOrigin("all");
    setKind("all");
    setOrder("new");
    setPinnedOnly(false);
  }
  async function persist(next: LibraryState) {
    await invoke("save_library_state", { state: next });
    setState(next);
  }
  async function importFiles(files: File[]) {
    const saved: Upload[] = [];
    try {
      for (const file of files) {
        const problem = attachmentError(file);
        if (problem) throw Error(problem);
        saved.push(
          await invoke<Upload>("import_library_upload", { name: file.name, dataUrl: await dataUrl(file) }),
        );
      }
      return saved;
    } catch (reason) {
      for (const file of saved) await invoke("delete_library_upload", { id: file.id }).catch(() => {});
      throw reason;
    }
  }
  function beginCreate(files: File[] = []) {
    if (busy || !ready) return;
    setError("");
    setDraft({
      isNew: true,
      group: {
        id: "batch-" + crypto.randomUUID(),
        date: Date.now(),
        origin: "user",
        files: [],
        title: "",
        text: "",
        linkedFolderIds: [],
        archives: [],
      },
      title: "",
      text: "",
      folderId: selectedFolder,
      linkedFolderIds: [],
      removed: [],
      archives: [],
      pending: files.map((file) => ({ id: crypto.randomUUID(), file })),
    });
  }
  const drop = useFileDrop(
    ready && !busy && !draft && !deleting,
    0,
    Number.MAX_SAFE_INTEGER,
    (files) => beginCreate(files),
    setError,
  );
  async function open(file: LibraryFile) {
    try {
      if(file.video){setVideoViewer(file.video);return;}
      if(file.audio){setAudioViewer(file.audio);return;}
      if (file.image) {setImageViewer(file.image);return;}
      if (file.documentId) {
        await invoke("open_document", { id: file.documentId });
        return;
      }
      if (file.uploadId) await invoke("open_library_upload", { id: file.uploadId });
      else if (file.historyRef) await invoke("open_history_library_file", { ...file.historyRef });
      else if (file.dataUrl)
        await invoke("open_attachment_in_default_app", { name: file.name, dataUrl: file.dataUrl });
    } catch (reason) {
      setError(t("Не удалось открыть файл.") + " " + String(reason));
    }
  }
  async function download(file: LibraryFile) {
    try {
      if(file.video){await invoke("export_stored_video_download",{path:file.video.path});return;}
      if(file.audio){await invoke("export_stored_audio_download",{path:file.audio.path});return;}
      if(file.image){await invoke("export_stored_image_download",{path:file.image.path});return;}
      const destination = await save({ defaultPath: file.name, title: t("Сохранить как") });
      if (!destination) return;
      if (file.documentId) await invoke("export_document", { id: file.documentId, destination });
      else if (file.uploadId) await invoke("export_library_upload", { id: file.uploadId, destination });
      else if (file.historyRef)
        await invoke("export_history_library_file", { ...file.historyRef, destination });
      else if (file.dataUrl)
        await invoke("export_library_attachment", { dataUrl: file.dataUrl, destination });
    } catch (reason) {
      setError(t("Не удалось сохранить файл.") + " " + String(reason));
    }
  }

  async function downloadArchive(archive: LibraryArchive, group: Group) {
    if (uploadLock.current) return;
    uploadLock.current = true;
    setBusy(true);
    setError("");
    try {
      const files = archive.fileIds.flatMap((id) => {
        const file = group.files.find((item) => item.id === id);
        return file ? [file] : [];
      });
      if (!files.length) throw Error(t("В архиве нет файлов."));
      const destination = await save({
        defaultPath: archive.name + ".zip",
        title: t("Скачать архив"),
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      });
      if (!destination) return;
      await invoke("export_library_archive", {
        destination,
        files: await Promise.all(files.map(async (file) => {
          const reference = file.historyRef ?? historyFiles.find((item) => item.id === file.id)?.historyRef;
          return {
            name: file.name,
            documentId: file.documentId,
            uploadId: file.uploadId,
            historyRef: reference,
            dataUrl: file.video ? await invoke<string>("read_generated_video",{path:file.video.path}) : file.audio ? await invoke<string>("read_generated_audio",{path:file.audio.path}) : file.image ? await invoke<string>("read_generated_image",{path:file.image.path}) : reference ? undefined : file.dataUrl,
          };
        })),
      });
    } catch (reason) {
      setError(t("Не удалось сохранить архив.") + " " + String(reason));
    } finally {
      uploadLock.current = false;
      setBusy(false);
    }
  }
  function renderLibraryFile(file: LibraryFile) {
    return (
      <div className="library-file-row" key={file.id}>
        <button className="library-file" onClick={() => void open(file)}>
          <span className="library-file-symbol">
            <FileIcon />
          </span>
          <span className="library-file-info">
            <strong>{file.name}</strong>{file.image&&<small>{file.image.editedByUser?t("Изменено пользователем"):t("Оригинал")}</small>}
            <small>
              {file.size >= 1048576
                ? (file.size / 1048576).toFixed(1) + " MB"
                : Math.max(1, Math.round(file.size / 1024)) + " KB"}
            </small>
          </span>
        </button>
        <button
          className="library-download"
          aria-label={file.image?t("Скачать фото в Загрузки"):t("Сохранить как")}
          data-tooltip={file.image?t("Скачать фото в Загрузки"):t("Сохранить как")}
          onClick={() => void download(file)}
        >
          <ActionIcon kind="save" />
        </button>
      </div>
    );
  }

  async function cleanup(files: LibraryFile[]) {
    for (const file of files)
      if (file.uploadId) {
        try {
          await invoke("delete_library_upload", { id: file.uploadId });
        } catch (reason) {
          setError(t("Не удалось удалить файл.") + " " + String(reason));
        }
      }
  }
  async function removeGroup(group: Group) {
    if (uploadLock.current) return;
    uploadLock.current = true;
    setBusy(true);
    try {
      await persist({
        ...state,
        groups: {
          ...state.groups,
          [group.id]: { ...state.groups[group.id], title: group.title, text: group.text, deleted: true },
        },
        hidden: [...new Set([...state.hidden, ...group.files.map((file) => file.id)])],
      });
      await cleanup(group.files);
      setDeleting(null);
    } catch (reason) {
      setError(String(reason));
    } finally {
      uploadLock.current = false;
      setBusy(false);
    }
  }
  function beginEdit(group: Group) {
    setDraft({
      group,
      title: group.title,
      text: group.text,
      titleHtml: group.titleHtml,
      textHtml: group.textHtml,
      folderId: group.folderId ?? null,
      linkedFolderIds: [...group.linkedFolderIds],
      archives: group.archives.map((archive) => ({ ...archive, fileIds: [...archive.fileIds] })),
      removed: [],
      pending: [],
    });
  }
  function chooseReplacement(id: string) {
    replacement.current = id;
    editInput.current?.click();
  }
  function addPending(files: File[]) {
    const replaceId = replacement.current;
    replacement.current = undefined;
    setDraft((current) =>
      current
        ? {
            ...current,
            pending: [
              ...current.pending.filter((item) => !replaceId || item.replaceId !== replaceId),
              ...files
                .slice(0, replaceId ? 1 : files.length)
                .map((file) => ({ id: crypto.randomUUID(), file, replaceId })),
            ],
          }
        : null,
    );
  }
  async function saveDraft() {
    if (!draft || uploadLock.current) return;
    const current = draft;
    uploadLock.current = true;
    setBusy(true);
    setError("");
    let saved: Upload[] = [];
    try {
      saved = await importFiles(current.pending.map((item) => item.file));
      const removedIds = [
        ...current.removed,
        ...current.pending.flatMap((item) => (item.replaceId ? [item.replaceId] : [])),
      ];
      const replacements = new Map<string, string>();
      current.pending.forEach((item, index) => {
        const id = "upload-" + saved[index].id;
        replacements.set(item.id, id);
        if (item.replaceId) replacements.set(item.replaceId, id);
      });
      const availableIds = new Set([
        ...current.group.files.filter((file) => !removedIds.includes(file.id)).map((file) => file.id),
        ...saved.map((file) => "upload-" + file.id),
      ]);
      const archives = (current.archives ?? []).map((archive) => ({
        ...archive,
        name: (
          archive.name
            .trim()
            .replace(/\.zip$/i, "")
            .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-") || t("Архив")
        ).slice(0, 100),
        fileIds: [
          ...new Set(
            archive.fileIds.map((id) => replacements.get(id) ?? id).filter((id) => availableIds.has(id)),
          ),
        ],
      }));
      const next = {
        ...state,
        groups: {
          ...state.groups,
          [current.group.id]: {
            ...state.groups[current.group.id],
            archives,
            folderId: current.folderId,
            linkedFolderIds: current.linkedFolderIds,
            pinned: current.group.pinned,
            standalone:
              current.group.files.filter((file) => !removedIds.includes(file.id)).length + saved.length === 0,
            deleted: false,
            titleHtml: sanitizeNoteHtml(current.titleHtml ?? plainNoteHtml(current.title)),
            textHtml: sanitizeNoteHtml(current.textHtml ?? plainNoteHtml(current.text)),
            title: current.title.trim().slice(0, 100),
            text: current.text.trim().slice(0, 350),
            origin: current.group.origin,
            chat: current.group.chat,
            date: current.group.date,
          },
        },
        hidden: [...new Set([...state.hidden, ...removedIds])],
        uploadGroups: {
          ...state.uploadGroups,
          ...Object.fromEntries(saved.map((file) => [file.id, current.group.id])),
        },
      };
      await persist(next);
      setUploads((items) => [...saved, ...items]);
      setDraft(null);
      await cleanup(current.group.files.filter((file) => removedIds.includes(file.id)));
    } catch (reason) {
      for (const file of saved) await invoke("delete_library_upload", { id: file.id }).catch(() => {});
      setError(String(reason));
    } finally {
      uploadLock.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      {videoViewer&&<VideoPreview record={videoViewer} onClose={()=>setVideoViewer(null)}/>}
      {audioViewer&&<AudioPreview record={audioViewer} onClose={()=>setAudioViewer(null)}/>}
      {imageViewer&&<ImageViewer images={allImages} initialIndex={Math.max(0,allImages.findIndex(i=>i.path===imageViewer.path))} onClose={()=>setImageViewer(null)}/>}
    <section
      {...drop.handlers}
      className={"personal-notes document-library " + (drop.hover ? "library-drop-active" : "")}
      aria-label={t("Библиотека документов")}
    >
      <FolderNavigation
        allLabel={t("Все файлы")}
        allActive={!hasFilters}
        onAll={() => {
          reset();
          navigate(null);
          setFilterOpen(false);
        }}
        canBack={navigation.index > 0}
        canForward={navigation.index < navigation.items.length - 1}
        onBack={() => stepNavigation(-1)}
        onForward={() => stepNavigation(1)}
        crumbs={folderBreadcrumbs(state.folders, selectedFolder)}
        onCrumb={navigate}
      />
      <LibraryFolders
        filterOpen={filterOpen}
        onOpen={() => setFilterOpen(false)}
        folders={state.folders}
        selected={selectedFolder}
        count={(id) => groups.filter((group) => group.folderId === id).length}
        disabled={busy || !ready}
        onSelect={navigate}
        onSave={saveFolder}
        onDelete={deleteFolder}
        onPin={pinFolder}
      />
      <div className={"notes-create-shortcut notes-filter-shortcut " + (filterOpen ? "is-open" : "")}>
        <button
          ref={filterButton}
          className={"notes-create-trigger " + (hasFilters ? "active" : "")}
          aria-label={t("Поиск и фильтры")}
          aria-haspopup="dialog"
          aria-expanded={filterOpen}
          onClick={() => setFilterOpen((value) => !value)}
        >
          <span className="notes-create-tab-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h7m4 0h5M4 17h3m4 0h9" />
              <circle cx="13" cy="7" r="2" />
              <circle cx="9" cy="17" r="2" />
            </svg>
            {hasFilters && <span className="notes-filter-dot" />}
          </span>
          <span className="notes-create-tab-label">{t("Поиск и фильтры")}</span>
        </button>
      </div>
      <div className="notes-create-shortcut">
        <button
          className="notes-create-trigger"
          disabled={busy || !ready}
          aria-label={t("Добавить файлы")}
          onClick={() => beginCreate()}
        >
          <span className="notes-create-tab-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </span>
          <span className="notes-create-tab-label">{t(busy ? "Добавляем файлы…" : "Добавить файлы")}</span>
        </button>
      </div>
      {filterOpen && (
        <>
          <div className="notes-folder-menu-backdrop" onPointerDown={() => setFilterOpen(false)} />
          <div
            className="notes-folder-menu notes-filter-menu"
            role="dialog"
            aria-label={t("Поиск и фильтры")}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setFilterOpen(false);
                filterButton.current?.focus();
              }
            }}
          >
            <header>
              <strong>{t("Поиск и фильтры")}</strong>
              <button
                aria-label={t("Закрыть")}
                onClick={() => {
                  setFilterOpen(false);
                  filterButton.current?.focus();
                }}
              >
                <CloseIcon size={15} />
              </button>
            </header>
            <label className="notes-filter-search">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="10" cy="10" r="6" />
                <path d="m15 15 5 5" />
              </svg>
              <input
                autoFocus
                maxLength={160}
                aria-label={t("Поиск по файлам")}
                placeholder={t("Поиск по файлам")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query && (
                <button aria-label={t("Очистить поиск")} onClick={() => setQuery("")}>
                  <CloseIcon size={15} />
                </button>
              )}
            </label>
            <div className="notes-filter-fields">
              <NoteChoice
                label={t("Папка")}
                value={selectedFolder ?? "all"}
                options={[{ value: "all", label: t("Все файлы") }, ...folderOptions]}
                onChange={(value) => navigate(value === "all" ? null : value)}
              />
              <NoteChoice
                label={t("Источник")}
                value={origin}
                options={[
                  { value: "all", label: t("Все") },
                  { value: "model", label: t("От модели") },
                  { value: "user", label: t("Отправлено вами") },
                ]}
                onChange={setOrigin}
              />
              <NoteChoice
                label={t("Тип файла")}
                value={kind}
                options={[
                  { value: "all", label: t("Все") },
                  { value: "documents", label: t("Документы") },
                  { value: "images", label: t("Изображения") },
                  { value: "video", label: t("Video generation") }, { value: "audio", label: t("Аудио") },
                  { value: "text", label: t("Текст и код") },
                ]}
                onChange={setKind}
              />
              <NoteChoice
                label={t("Порядок")}
                value={order}
                options={[
                  { value: "new", label: t("Сначала новые") },
                  { value: "old", label: t("Сначала старые") },
                ]}
                onChange={setOrder}
              />
            </div>
            <label className="notes-pinned-filter">
              <span>{t("Только закреплённые")}</span>
              <input
                type="checkbox"
                checked={pinnedOnly}
                onChange={(event) => setPinnedOnly(event.target.checked)}
              />
              <span className="notes-filter-switch" aria-hidden="true" />
            </label>
            <footer>
              <span role="status">{t("Найдено: {{count}}", { count: filtered.length })}</span>
              <button onClick={reset}>{t("Сбросить фильтры")}</button>
            </footer>
          </div>
        </>
      )}
      {(error||audioError) && (
        <p className="notes-error" role="alert">
          {error||audioError}
          <button aria-label={t("Закрыть")} onClick={() => {setError("");setAudioError("");}}>
            <CloseIcon size={15} />
          </button>
        </p>
      )}
      {busy && (
        <p className="library-progress" role="status">
          {t("Сохраняем…")}
        </p>
      )}
      <div className="notes-layout">
        <div ref={feed} className="notes-feed library-feed">
          <div className="notes-feed-inner">
            {filtered.length ? (
              filtered.slice(0, visibleCount).map((group) => (
                <article tabIndex={0} className="library-entry" key={group.id}>
                  <div className="library-group-header">
                    <div className="library-source">
                      {group.pinned && (
                        <span data-tooltip={t("Закреплено")}>
                          <PinnedStarIcon />
                        </span>
                      )}
                      {group.origin === "user" && <span>{t("Отправлено вами")}</span>}
                      <time>
                        {group.date
                          ? new Intl.DateTimeFormat(locale(), {
                              day: "numeric",
                              month: "long",
                              year: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            }).format(group.date)
                          : t("Без даты")}
                      </time>
                      {group.chat && (
                        <button
                          className="note-source"
                          aria-label={t("Открыть исходный чат")}
                          data-tooltip={t("Открыть исходный чат")}
                          onClick={() => onChat(group.chat!.id)}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="m9 4-5 5 5 5M4 9h11a5 5 0 0 1 5 5v5" />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                  {group.title && (
                    <div
                      role="heading"
                      aria-level={3}
                      className="library-group-title"
                      dangerouslySetInnerHTML={{
                        __html: sanitizeNoteHtml(group.titleHtml ?? plainNoteHtml(group.title)),
                      }}
                    />
                  )}
                  {group.text && (
                    <div
                      className="library-group-text"
                      dangerouslySetInnerHTML={{
                        __html: sanitizeNoteHtml(group.textHtml ?? plainNoteHtml(group.text)),
                      }}
                    />
                  )}
                  <div className="library-group-files">
                    {group.files
                      .filter((file) => !group.archives.some((archive) => archive.fileIds.includes(file.id)))
                      .map(renderLibraryFile)}
                  </div>
                  <div className="library-group-archives">
                    {group.archives.map((archive) => (
                      <LibraryArchiveView
                        key={archive.id}
                        archive={archive}
                        files={group.files.filter((file) => archive.fileIds.includes(file.id))}
                        busy={busy}
                        onDownload={() => void downloadArchive(archive, group)}
                        renderFile={(id) => {
                          const file = group.files.find((item) => item.id === id);
                          return file ? renderLibraryFile(file) : null;
                        }}
                      />
                    ))}
                  </div>
                  {group.linkedFolderIds.length > 0 && (
                    <div className="library-linked-folders">
                      {group.linkedFolderIds.map((id) => {
                        const folder = state.folders.find((item) => item.id === id);
                        return folder ? (
                          <button key={id} className="library-folder-link" onClick={() => navigate(id)}>
                            <LibraryFolderIcon />
                            <span>{folder.name}</span>
                            <small>{groups.filter((item) => item.folderId === id).length}</small>
                            <svg viewBox="0 0 20 20" aria-hidden="true">
                              <path d="m7 5 5 5-5 5" />
                            </svg>
                          </button>
                        ) : null;
                      })}
                    </div>
                  )}
                  <div className="library-group-actions">
                    <button
                      aria-pressed={!!group.pinned}
                      className={group.pinned ? "active" : ""}
                      disabled={busy}
                      aria-label={t(group.pinned ? "Открепить запись" : "Закрепить запись")}
                      data-tooltip={t(group.pinned ? "Открепить запись" : "Закрепить запись")}
                      onClick={() => void pinGroup(group)}
                    >
                      {group.pinned ? <PinnedStarIcon /> : <LibraryPinIcon />}
                    </button>
                    <button
                      disabled={busy}
                      aria-label={t("Редактировать запись")}
                      data-tooltip={t("Редактировать запись")}
                      onClick={() => beginEdit(group)}
                    >
                      <ActionIcon kind="edit" />
                    </button>
                    <button
                      disabled={busy}
                      aria-label={t("Удалить запись")}
                      data-tooltip={t("Удалить запись")}
                      onClick={() => setDeleting(group)}
                    >
                      <ActionIcon kind="delete" />
                    </button>
                  </div>
                </article>
              ))
            ) : (
              <div className="notes-welcome">
                <h2>
                  {t(
                    !ready ? "Открываем файлы…" : hasFilters ? "Файлов не найдено" : "Соберите важные файлы",
                  )}
                </h2>
                <p>
                  {t(
                    hasFilters
                      ? "Попробуйте изменить поиск или фильтры."
                      : "Добавьте файл сюда или отправьте его в чат.",
                  )}
                </p>
                <button className="library-empty-add" disabled={busy || !ready} onClick={() => beginCreate()}>
                  {t("Добавить файлы")}
                </button>
              </div>
            )}
            {filtered.length > visibleCount && (
              <div className="notes-more">
                <button onClick={() => setVisibleCount((count) => count + 40)}>{t("Показать ещё")}</button>
              </div>
            )}
          </div>
        </div>
      </div>
      {draft && (
        <div className="modal-backdrop">
          <section
            className="notes-dialog library-edit-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="library-edit-title"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !busy) setDraft(null);
              if (event.key === "Tab") {
                const items = [
                  ...event.currentTarget.querySelectorAll<HTMLElement>(
                    "button:not(:disabled),input:not([hidden]):not(:disabled),textarea:not(:disabled),[contenteditable=true]",
                  ),
                ];
                const first = items[0],
                  last = items[items.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                  event.preventDefault();
                  last?.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first?.focus();
                }
              }
            }}
          >
            <header>
              <h2 id="library-edit-title">{t(draft.isNew ? "Добавить файлы" : "Редактировать запись")}</h2>
              <button
                className="library-editor-close"
                disabled={busy}
                aria-label={t("Закрыть")}
                data-tooltip={t("Закрыть")}
                onClick={() => setDraft(null)}
              >
                <CloseIcon size={15} />
              </button>
            </header>
            <div className="library-edit-content">
              <LibraryRichField
                label={t("Заголовок")}
                text={draft.title}
                html={draft.titleHtml}
                limit={100}
                singleLine
                formatTarget={activeRichFormat}
                disabled={busy}
                onChange={(title, titleHtml) =>
                  setDraft((current) => (current ? { ...current, title, titleHtml } : null))
                }
              />
              <LibraryRichField
                label={t("Короткое описание")}
                text={draft.text}
                html={draft.textHtml}
                limit={350}
                formatTarget={activeRichFormat}
                onAttachFiles={() => {
                  replacement.current = undefined;
                  editInput.current?.click();
                }}
                disabled={busy}
                onChange={(text, textHtml) =>
                  setDraft((current) => (current ? { ...current, text, textHtml } : null))
                }
              />
              <input
                ref={editInput}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  addPending(Array.from(event.target.files ?? []));
                  event.target.value = "";
                }}
              />
              <div className="library-edit-files">
                {draft.group.files
                  .filter((file) => !draft.removed.includes(file.id))
                  .map((file) => (
                    <div className="library-edit-file" key={file.id}>
                      <FileIcon />
                      <span>
                        {draft.pending.find((item) => item.replaceId === file.id)?.file.name ?? file.name}
                      </span>
                      <button
                        disabled={busy}
                        aria-label={t("Заменить файл")}
                        data-tooltip={t("Заменить файл")}
                        onClick={() => chooseReplacement(file.id)}
                      >
                        <ActionIcon kind="edit" />
                      </button>
                      <button
                        disabled={busy}
                        aria-label={t("Удалить файл")}
                        data-tooltip={t("Удалить файл")}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            removed: [...draft.removed, file.id],
                            pending: draft.pending.filter((item) => item.replaceId !== file.id),
                          })
                        }
                      >
                        <ActionIcon kind="delete" />
                      </button>
                    </div>
                  ))}
                {draft.pending
                  .filter((item) => !item.replaceId)
                  .map((item, index) => (
                    <div className="library-edit-file" key={index}>
                      <FileIcon />
                      <span>{item.file.name}</span>
                      <button
                        disabled={busy}
                        aria-label={t("Удалить файл")}
                        onClick={() =>
                          setDraft({ ...draft, pending: draft.pending.filter((value) => value !== item) })
                        }
                      >
                        <ActionIcon kind="delete" />
                      </button>
                    </div>
                  ))}
              </div>
              <LibraryArchiveEditor
                archives={draft.archives ?? []}
                files={[
                  ...draft.group.files
                    .filter((file) => !draft.removed.includes(file.id))
                    .map((file) => ({
                      id: file.id,
                      name: draft.pending.find((item) => item.replaceId === file.id)?.file.name ?? file.name,
                    })),
                  ...draft.pending
                    .filter((item) => !item.replaceId)
                    .map((item) => ({ id: item.id, name: item.file.name })),
                ]}
                busy={busy}
                onChange={(archives) => setDraft({ ...draft, archives })}
              />
              <div className="library-editor-folders" inert={busy}>
                <NoteChoice
                  label={t("Прикрепить папку")}
                  value="choose"
                  options={[
                    { value: "choose", label: t("Выбрать папку") },
                    ...folderOptions.filter((option) => !draft.linkedFolderIds.includes(option.value)),
                  ]}
                  onChange={(value) => {
                    if (value !== "choose")
                      setDraft({ ...draft, linkedFolderIds: [...draft.linkedFolderIds, value] });
                  }}
                />
                {draft.linkedFolderIds.map((id) => (
                  <div className="library-edit-file" key={id}>
                    <LibraryFolderIcon />
                    <span>
                      {state.folders.find((folder) => folder.id === id)?.name ?? t("Папка была удалена.")}
                    </span>
                    <button
                      disabled={busy}
                      aria-label={t("Убрать папку из записи")}
                      data-tooltip={t("Убрать папку из записи")}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          linkedFolderIds: draft.linkedFolderIds.filter((item) => item !== id),
                        })
                      }
                    >
                      <ActionIcon kind="delete" />
                    </button>
                  </div>
                ))}
              </div>
              <button
                className="library-add-to-group"
                disabled={busy}
                onClick={() => {
                  replacement.current = undefined;
                  editInput.current?.click();
                }}
              >
                <ActionIcon kind="add" />
                {t("Добавить файлы")}
              </button>
              {error && (
                <p className="notes-error" role="alert">
                  {error}
                </p>
              )}
            </div>
            <footer className="library-editor-footer">
              <div className="library-footer-folder" inert={busy}>
                <NoteChoice
                  label={t("Поместить в папку")}
                  value={draft.folderId ?? "root"}
                  options={[{ value: "root", label: t("Без папки") }, ...folderOptions]}
                  onChange={(value) => setDraft({ ...draft, folderId: value === "root" ? null : value })}
                />
              </div>
              <button disabled={busy} onClick={() => setDraft(null)}>
                {t("Отмена")}
              </button>
              <button
                className="library-save-button"
                disabled={
                  busy ||
                  (!draft.pending.length &&
                    !draft.group.files.some((file) => !draft.removed.includes(file.id)) &&
                    !draft.linkedFolderIds.length &&
                    !draft.title.trim() &&
                    !draft.text.trim())
                }
                onClick={() => void saveDraft()}
              >
                {t(busy ? "Сохраняем…" : "Сохранить")}
              </button>
            </footer>
          </section>
        </div>
      )}
      {deleting && (
        <RecordDeleteDialog
          name={deleting.title || deleting.files[0]?.name}
          title={t("Удалить запись?")}
          message={t("Файлы исчезнут из библиотеки. В исходном чате они останутся.")}
          busy={busy}
          error={error}
          onCancel={() => setDeleting(null)}
          onConfirm={() => void removeGroup(deleting)}
        />
      )}
    </section>
    </>
  );
}
