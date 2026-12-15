/**
 * 제어문자를 제거하고 경로 구분자를 `_`로 바꿔 안전한 다운로드 파일명을 만든다.
 * 정상 파일명의 앞뒤 공백은 보존하고, 공백뿐이거나 `.`·`..`일 때만 `"download"`를 쓴다.
 */
export function safeDownloadName(raw: string): string {
  let cleaned = "";
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    cleaned += ch === "/" || ch === "\\" ? "_" : ch;
  }
  if (cleaned.trim() === "" || cleaned === "." || cleaned === "..") {
    return "download";
  }
  return cleaned;
}

/** ASCII fallback과 RFC 5987 UTF-8 파일명을 함께 실은 attachment Content-Disposition 헤더 값을 만든다. */
export function contentDisposition(title: string): string {
  const name = safeDownloadName(title);
  const asciiFallback = Array.from(name, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    if (code > 0x7e || ch === '"' || ch === "\\" || ch === ";") return "_";
    return ch;
  }).join("");
  const encoded = encodeURIComponent(name).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
