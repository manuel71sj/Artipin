// 파일 형식 표시 이름. 서버 컴포넌트(홈 목록)와 클라이언트 컴포넌트(필터)가 함께 쓰므로 "use client" 밖에 둔다.
export const KIND_LABEL = {
  image: "이미지",
  html: "HTML",
  pdf: "PDF",
  site: "사이트",
} as const;
