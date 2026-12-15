export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { db } = await import("@/db");
    const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
    migrate(db, { migrationsFolder: "./drizzle" });
    try {
      const { cleanupOrphanUploads } = await import("@/lib/storage");
      await cleanupOrphanUploads();
    } catch (err) {
      console.error("[storage] 고아 업로드 정리 실패:", err);
    }
  }
}
