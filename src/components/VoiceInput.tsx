import { CloseIcon } from "./ui/CloseIcon";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useVoiceInput } from "../lib/voiceInput";
import { t } from "../i18n";
export type VoiceController = ReturnType<typeof useVoiceInput>;
function MicrophoneIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="3" width="6" height="12" rx="3" />
      <path d="M6 10v2a6 6 0 0 0 12 0v-2M12 18v3m-3 0h6" />
    </svg>
  );
}
function MicrophonePermission({ voice }: { voice: VoiceController }) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return createPortal(
    <div
      className="modal-backdrop microphone-permission-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) voice.cancel();
      }}
    >
      <div
        className="rename-modal microphone-permission-modal"
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="microphone-permission-title"
        aria-describedby="microphone-permission-description"
        onKeyDown={(event) => {
          if (event.key === "Tab") {
            const buttons = [...dialog.current!.querySelectorAll<HTMLButtonElement>("button")];
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (event.shiftKey && index <= 0) {
              event.preventDefault();
              buttons[buttons.length - 1]?.focus();
            } else if (!event.shiftKey && (index === buttons.length - 1 || index < 0)) {
              event.preventDefault();
              buttons[0]?.focus();
            }
          }
        }}
      >
        <div className="permission-microphone-symbol">
          <MicrophoneIcon />
        </div>
        <h2 id="microphone-permission-title">{t("Разрешить CosmoCode доступ к микрофону?")}</h2>
        <p id="microphone-permission-description">
          {t("Нажмите для записи. Распознавание — на вашем компьютере.")}
        </p>
        <div className="modal-actions">
          <button type="button" onClick={voice.cancel}>
            {t("Не сейчас")}
          </button>
          <button type="button" className="create-button" onClick={() => void voice.grantPermission()}>
            {t("Разрешить микрофон")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
export function VoiceInput({ voice, disabled = false }: { voice: VoiceController; disabled?: boolean }) {
  const active = voice.phase !== "idle",
    showTime = voice.phase === "recording" || voice.phase === "transcribing";
  const label =
    voice.phase === "recording"
      ? t("Завершить диктовку")
      : active
        ? t("Отменить голосовой ввод")
        : voice.apiReady || (voice.status?.modelReady && voice.status.runtimeReady && !voice.status.busy)
          ? t("Голосовой ввод")
          : t("Настроить голосовой ввод");
  return (
    <div className={"voice-input " + (showTime ? "with-timer" : "")}>
      <button
        className={
          "voice-button " + (active ? "active" : "") + (voice.phase === "recording" ? " recording" : "")
        }
        type="button"
        disabled={disabled || voice.checking}
        aria-label={label}
        data-tooltip={label}
        aria-pressed={active}
        onClick={() => {
          if (voice.phase === "recording") void voice.finish();
          else if (active) voice.cancel();
          else void voice.start();
        }}
      >
        {voice.phase === "transcribing" ? (
          <svg className="voice-spinner" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3a9 9 0 1 1-9 9" />
          </svg>
        ) : (
          <MicrophoneIcon />
        )}
      </button>
      <span className="voice-timer" aria-hidden={!showTime}>
        {t("{{seconds}} с", { seconds: voice.seconds })}
      </span>
      <span className="voice-announcement" role="status">
        {voice.phase === "recording"
          ? t("Идёт запись")
          : voice.phase === "transcribing"
            ? t("Распознаём речь…")
            : ""}
      </span>
      {voice.error && (
        <div className="voice-status" role="status" aria-live="polite">
          <span>{voice.error}</span>
          <button
            className="voice-retry"
            type="button"
            disabled={voice.checking}
            onClick={() => void voice.start()}
          >
            {t("Попробовать снова")}
          </button>
          <button type="button" onClick={voice.dismissError} aria-label={t("Закрыть")}>
            <CloseIcon size={15} />
          </button>
        </div>
      )}
      {voice.phase === "permission" && <MicrophonePermission voice={voice} />}
    </div>
  );
}
