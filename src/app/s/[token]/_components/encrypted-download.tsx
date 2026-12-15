"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import { safeDownloadName } from "@/lib/download";

type SetDownloadBlob = (blob: Blob | null) => void;

const DownloadBlobContext = createContext<Blob | null>(null);
const SetDownloadBlobContext = createContext<SetDownloadBlob | null>(null);

/** 암호화 공유 뷰어와 상단 다운로드 버튼이 복호화된 평문 Blob을 공유한다. */
export function EncryptedShare({ children }: { children: ReactNode }) {
  const [blob, setBlob] = useState<Blob | null>(null);
  return (
    <SetDownloadBlobContext.Provider value={setBlob}>
      <DownloadBlobContext.Provider value={blob}>
        {children}
      </DownloadBlobContext.Provider>
    </SetDownloadBlobContext.Provider>
  );
}

/** 복호화된 평문 Blob을 등록·초기화하는 안정된 setter를 돌려준다. */
export function useEncryptedDownload(): SetDownloadBlob {
  const setBlob = useContext(SetDownloadBlobContext);
  if (!setBlob) {
    throw new Error("EncryptedShare 안에서만 사용할 수 있습니다.");
  }
  return setBlob;
}

/** 복호화가 끝난 뒤 상단 바에서 평문 원본을 다운로드한다. */
export function EncryptedDownloadButton({ title }: { title: string }) {
  const blob = useContext(DownloadBlobContext);
  if (!blob) return null;

  function download() {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = safeDownloadName(title);
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 브라우저가 다운로드를 시작하기 전에 blob URL이 해제되지 않도록 여유를 둔다.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <button type="button" className="copy-link" onClick={download}>
      원본 다운로드
    </button>
  );
}
