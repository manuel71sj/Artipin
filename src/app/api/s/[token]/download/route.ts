import { NextResponse } from "next/server";
import { contentDisposition } from "@/lib/download";
import { findViewableFile } from "@/lib/shared-file";
import { openOriginalStream, originalSize } from "@/lib/storage";
import { isUnlocked } from "@/lib/unlock";

type RouteContext = { params: Promise<{ token: string }> };

function downloadHeaders(title: string, size: number) {
  return {
    "Content-Type": "application/octet-stream",
    "Content-Length": String(size),
    "Content-Disposition": contentDisposition(title),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  };
}

// 댓글 링크에서 비암호화 원본 파일을 첨부 다운로드한다.
// 보기 전용 토큰(기본값 false)·암호화 파일은 404, 비밀번호 미해제는 403(원본 유무 추측 방지).
async function handle(token: string, headOnly: boolean) {
  const found = await findViewableFile(token);
  if (found.status !== "ok" || found.file.encrypted) {
    return new NextResponse(null, { status: 404 });
  }
  if (!(await isUnlocked(found.file))) {
    return NextResponse.json(
      { error: "비밀번호가 필요합니다." },
      { status: 403 },
    );
  }
  if (headOnly) {
    const size = await originalSize(found.file);
    if (size === null) return new NextResponse(null, { status: 404 });
    return new NextResponse(null, {
      headers: downloadHeaders(found.file.title, size),
    });
  }
  const opened = await openOriginalStream(found.file);
  if (!opened) {
    return new NextResponse(null, { status: 404 });
  }
  return new NextResponse(opened.stream, {
    headers: downloadHeaders(found.file.title, opened.size),
  });
}

export async function GET(_request: Request, { params }: RouteContext) {
  return handle((await params).token, false);
}

// Next.js 자동 HEAD는 GET 본문 스트림을 소비·취소하지 않으므로 파일 핸들을 열지 않고 크기만 조회한다.
export async function HEAD(_request: Request, { params }: RouteContext) {
  return handle((await params).token, true);
}
