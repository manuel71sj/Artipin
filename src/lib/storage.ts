import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile as read,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { eq, isNull } from "drizzle-orm";
import yauzl from "yauzl";
import { db, uploadsDir } from "@/db";
import { files, fileVersions } from "@/db/schema";
import {
  isConvertedTextName,
  mb,
  PDF_MAX_PAGES,
  PDF_PAGE_PX,
  PDF_TIMEOUT_MS,
  SITE_MAX_BYTES,
  SITE_MAX_ENTRIES,
  SITE_TYPES,
} from "@/lib/upload";

type Saved = { ok: true; storagePath: string } | { ok: false; error: string };

const BAD_ZIP = "zip 파일을 읽을 수 없습니다.";
const BAD_PATH = "zip 안에 허용되지 않는 경로가 있습니다.";

/**
 * zip을 dest에 푼다. 규칙을 어기면 거절 문구를, 통과하면 null을 돌려준다.
 * 항목은 하나씩 읽고 쓰기를 기다리므로, 어느 경로로 끝나든 진행 중인 쓰기가 남지 않는다.
 */
async function unzipInto(body: Buffer, dest: string): Promise<string | null> {
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.fromBufferPromise(body);
  } catch {
    return BAD_ZIP;
  }
  let entries = 0;
  let total = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      if (++entries > SITE_MAX_ENTRIES)
        return `zip 항목은 ${SITE_MAX_ENTRIES}개 이하만 올릴 수 있습니다.`;
      const name = entry.fileName;
      // 건너뛸 항목이라도 링크면 전체를 거절하므로 건너뛰기보다 먼저 본다.
      if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000)
        return "zip 안에 심볼릭 링크가 있습니다.";
      // macOS가 zip에 끼우는 메타데이터는 무시한다. 단일 최상위 폴더 판정에도 남지 않는다.
      if (name.split("/")[0] === "__MACOSX" || basename(name) === ".DS_Store")
        continue;
      if (name.endsWith("/")) continue;
      if (!SITE_TYPES.has(extname(name).slice(1).toLowerCase()))
        return `허용되지 않는 파일 형식이 zip 안에 있습니다: ${name}`;
      const target = resolve(dest, name);
      if (!target.startsWith(dest + sep)) return BAD_PATH;

      // 선언 크기는 믿지 않고 실제로 풀린 바이트를 센다.
      const chunks: Buffer[] = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        total += chunk.length;
        if (total > SITE_MAX_BYTES)
          return `압축을 푼 크기는 ${mb(SITE_MAX_BYTES)} 이하만 올릴 수 있습니다.`;
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      // 서빙할 때 UTF-8로 읽고 브리지를 넣으므로 단일 HTML 업로드와 같이 UTF-8만 받는다.
      if (/\.html?$/i.test(name)) {
        try {
          new TextDecoder("utf-8", { fatal: true }).decode(data);
        } catch {
          return `zip 안의 HTML은 UTF-8 인코딩만 올릴 수 있습니다: ${name}`;
        }
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    }
    return null;
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    // yauzl이 파일명 검증(드라이브 문자·절대 경로·..)에 실패하면 이 메시지로 던진다.
    if (
      /^(invalid relative path|absolute path|invalid characters)/.test(
        e.message,
      )
    )
      return BAD_PATH;
    // syscall이 있으면 파일 쓰기 오류다. a.css와 a.css/b.js처럼 경로가 겹치면 입력 오류, 나머지(디스크 등)는 서버 오류다.
    if (e.syscall) {
      if (e.code === "ENOTDIR" || e.code === "EEXIST" || e.code === "EISDIR")
        return BAD_ZIP;
      throw err;
    }
    return BAD_ZIP;
  } finally {
    zip.close();
  }
}

/**
 * zip을 풀어 `uploads/<uuid>/`로 저장한다. 임시 디렉터리에 먼저 풀고, 진입 디렉터리
 * (루트 또는 단일 최상위 폴더)만 rename 한 번으로 옮겨서 실패해도 흔적을 남기지 않는다.
 */
async function extractSite(name: string, body: Buffer): Promise<string | null> {
  const tmp = join(uploadsDir, `${name}.tmp`);
  try {
    await mkdir(tmp, { recursive: true });
    const error = await unzipInto(body, tmp);
    if (error) return error;
    const hasIndex = (es: Dirent[]) =>
      es.some((e) => e.isFile() && e.name === "index.html");
    const top = await readdir(tmp, { withFileTypes: true });
    let entryDir: string | null = null;
    if (hasIndex(top)) entryDir = tmp;
    else if (top.length === 1 && top[0].isDirectory()) {
      const inner = join(tmp, top[0].name);
      if (hasIndex(await readdir(inner, { withFileTypes: true })))
        entryDir = inner;
    }
    if (!entryDir)
      return "zip의 루트 또는 단일 최상위 폴더에 index.html이 있어야 합니다.";
    await rename(entryDir, join(uploadsDir, name));
    return null;
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * 업로드 본문을 저장한다. zip은 풀어서 디렉터리로, PDF는 페이지 PNG로 변환해 저장하며
 * 원본 바이트(`.orig`)도 함께 저장한다. 변환 업로드(`.md`·`.markdown`·`.json`)는 `original`이 주어지면 `.orig`에 저장한다.
 * 어느 단계에서든 실패하면 본문과 `.orig`를 모두 지워 고아를 남기지 않는다.
 */
export async function saveUpload(
  kind: "image" | "html" | "pdf" | "site",
  body: Buffer,
  original?: Buffer,
): Promise<Saved> {
  const name = randomUUID();
  let saved = false;
  try {
    await mkdir(uploadsDir, { recursive: true });
    if (kind === "site") {
      const error = await extractSite(name, body);
      if (error) return { ok: false, error };
      await writeFile(join(uploadsDir, `${name}.orig`), body);
      saved = true;
      return { ok: true, storagePath: name };
    }
    if (kind !== "pdf") {
      await writeFile(join(uploadsDir, name), body);
      if (original !== undefined) {
        await writeFile(join(uploadsDir, `${name}.orig`), original);
      }
      saved = true;
      return { ok: true, storagePath: name };
    }

    const dir = join(uploadsDir, name);
    await mkdir(dir, { recursive: true });
    try {
      await new Promise<void>((resolvePromise, reject) => {
        // 신뢰할 수 없는 PDF를 읽는 자식이라 비밀 env를 넘기지 않는다(NODE_ENV는 ProcessEnv 타입 때문에 함께 둔다). -l은 페이지 상한 초과를 알아챌 만큼만 렌더한다.
        const child = execFile(
          "pdftoppm",
          [
            "-png",
            "-scale-to",
            String(PDF_PAGE_PX),
            "-l",
            String(PDF_MAX_PAGES + 1),
            "-",
            join(dir, "p"),
          ],
          {
            timeout: PDF_TIMEOUT_MS,
            killSignal: "SIGKILL",
            env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
          },
          (err) => (err ? reject(err) : resolvePromise()),
        );
        // 자식이 먼저 죽으면 stdin에 EPIPE가 나는데, 실패 판정은 위 콜백의 에러로 한다.
        child.stdin?.on("error", () => {});
        child.stdin?.end(body);
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw err;
      return {
        ok: false,
        error: (err as { killed?: boolean }).killed
          ? "PDF 변환 시간이 초과되었습니다."
          : "PDF를 읽을 수 없습니다.",
      };
    }
    const pages = await readdir(dir);
    if (pages.length === 0)
      return { ok: false, error: "PDF를 읽을 수 없습니다." };
    if (pages.length > PDF_MAX_PAGES)
      return {
        ok: false,
        error: `PDF는 ${PDF_MAX_PAGES}페이지 이하만 올릴 수 있습니다.`,
      };
    // 출력명 p-1.png·p-01.png는 총 페이지 수에 따라 0 패딩이 달라지므로 {n}.png로 통일한다.
    await Promise.all(
      pages.map((f) =>
        rename(join(dir, f), join(dir, `${Number(f.slice(2, -4))}.png`)),
      ),
    );
    await writeFile(join(uploadsDir, `${name}.orig`), body);
    saved = true;
    return { ok: true, storagePath: name };
  } finally {
    if (!saved) await removeFile(name);
  }
}

/** PDF 페이지 PNG 디렉터리의 페이지 수. */
export async function pdfPageCount(storagePath: string): Promise<number> {
  return (await readdir(join(uploadsDir, storagePath))).length;
}

export function readFile(storagePath: string): Promise<Buffer> {
  return read(join(uploadsDir, storagePath));
}

export async function removeFile(storagePath: string): Promise<void> {
  // PDF·site는 디렉터리라 recursive가 필요하다. 원본 형제 파일(`.orig`)도 함께 지운다.
  await Promise.all([
    rm(join(uploadsDir, storagePath), { force: true, recursive: true }),
    rm(join(uploadsDir, `${storagePath}.orig`), { force: true }),
  ]);
}

type OriginalFileRef = {
  kind: "image" | "html" | "pdf" | "site";
  title: string;
  storagePath: string;
};

/** 비암호화 파일의 원본 저장 상대 경로를 돌려준다. */
export function originalStoragePath(file: OriginalFileRef): string {
  if (
    file.kind === "pdf" ||
    file.kind === "site" ||
    (file.kind === "html" && isConvertedTextName(file.title))
  ) {
    return `${file.storagePath}.orig`;
  }
  return file.storagePath;
}

/** 원본 파일이 디스크에 정규 파일로 존재하면 바이트 크기를 돌려준다. 없으면 null. */
export async function originalSize(
  file: OriginalFileRef,
): Promise<number | null> {
  const path = join(uploadsDir, originalStoragePath(file));
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** 원본 파일이 디스크에 정규 파일로 존재하는지 확인한다. */
export async function hasOriginal(file: OriginalFileRef): Promise<boolean> {
  return (await originalSize(file)) !== null;
}

/** 원본 파일 핸들을 먼저 열어 크기와 스트림을 돌려준다. 디스크에 없으면 null. */
export async function openOriginalStream(
  file: OriginalFileRef,
): Promise<{ stream: ReadableStream<Uint8Array>; size: number } | null> {
  const path = join(uploadsDir, originalStoragePath(file));
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      await handle.close();
      return null;
    }
    return {
      stream: Readable.toWeb(handle.createReadStream(), {
        strategy: {
          highWaterMark: 64 * 1024,
          size: (chunk) => (chunk as Uint8Array).byteLength,
        },
      }) as ReadableStream<Uint8Array>,
      size: info.size,
    };
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
}

const UPLOAD_ENTRY_RE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(\.orig|\.tmp)?$/;
const ORPHAN_GRACE_MS = 60 * 60 * 1000;

/**
 * 기동 시 uploads 디렉터리에서 유예 시간(1시간)이 지난 미참조 고아 업로드와 임시 디렉터리를 정리한다.
 * 개별 항목 오류는 기록하고 나머지를 계속 진행하며, 전체 실패 처리는 호출부(instrumentation)가 맡는다.
 */
export async function cleanupOrphanUploads(): Promise<void> {
  const entries = await readdir(uploadsDir);
  const cutoff = Date.now() - ORPHAN_GRACE_MS;
  const candidates: Array<{
    name: string;
    uuid: string;
    suffix: string | undefined;
    isDir: boolean;
  }> = [];

  for (const name of entries) {
    const match = UPLOAD_ENTRY_RE.exec(name);
    if (!match) continue;
    const [, uuid, suffix] = match;

    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(join(uploadsDir, name));
    } catch (err) {
      console.error("[storage] 고아 항목 정리 실패:", name, err);
      continue;
    }
    if (info.mtimeMs > cutoff) continue;

    const isDir = info.isDirectory();
    const validType =
      suffix === ".orig"
        ? info.isFile()
        : suffix === ".tmp"
          ? isDir
          : info.isFile() || isDir;
    if (!validType) continue;

    candidates.push({ name, uuid, suffix, isDir });
  }

  if (candidates.length === 0) return;

  const activeFiles = await db
    .select({ storagePath: files.storagePath })
    .from(files)
    .where(isNull(files.deletedAt));
  const activeVersions = await db
    .select({ storagePath: fileVersions.storagePath })
    .from(fileVersions)
    .innerJoin(files, eq(fileVersions.fileId, files.id))
    .where(isNull(files.deletedAt));

  const active = new Set<string>();
  for (const row of activeFiles) active.add(row.storagePath);
  for (const row of activeVersions) active.add(row.storagePath);

  let deleted = 0;
  for (const { name, uuid, suffix, isDir } of candidates) {
    if (suffix !== ".tmp" && active.has(uuid)) continue;
    try {
      await rm(join(uploadsDir, name), { recursive: isDir });
      deleted += 1;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("[storage] 고아 항목 정리 실패:", name, err);
      }
    }
  }

  if (deleted > 0) console.log(`[storage] 고아 업로드 ${deleted}건 정리`);
}
