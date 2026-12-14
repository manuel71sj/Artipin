"use client";

import { type ReactNode, useState } from "react";
import { KIND_LABEL } from "@/lib/file-kind";
import styles from "../home.module.css";

type Kind = keyof typeof KIND_LABEL;

// 행은 서버에서 그린 것을 그대로 받고, 제목·형식으로만 걸러 보여 준다.
export function FileFilter({
  items,
}: {
  items: { title: string; kind: Kind; row: ReactNode }[];
}) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind | "all">("all");
  const q = query.trim().toLowerCase();
  const shown = items.filter(
    (f) =>
      (kind === "all" || f.kind === kind) && f.title.toLowerCase().includes(q),
  );

  return (
    <>
      <div className={styles.filter}>
        <input
          type="search"
          className={styles.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="제목 검색"
          aria-label="제목 검색"
        />
        <fieldset className={styles.kindFilter}>
          <legend className="sr-only">형식</legend>
          {(["all", ...Object.keys(KIND_LABEL)] as (Kind | "all")[]).map(
            (k) => (
              <button
                key={k}
                type="button"
                className={styles.kindButton}
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
              >
                {k === "all" ? "전체" : KIND_LABEL[k]}
              </button>
            ),
          )}
        </fieldset>
      </div>
      {shown.length === 0 ? (
        <p className={styles.empty}>조건에 맞는 파일이 없습니다.</p>
      ) : (
        <ul className={styles.list}>{shown.map((f) => f.row)}</ul>
      )}
    </>
  );
}
