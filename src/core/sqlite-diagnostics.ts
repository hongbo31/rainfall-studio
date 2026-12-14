const categories = [
  "malformed-json",
  "missing-table",
  "missing-column",
  "missing-function",
  "sql-syntax",
  "function-arguments",
  "sqlite-other",
] as const;

export type SqliteFailureKind = typeof categories[number];

export function withSqliteOperation<T>(operation: string, action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string" && error.code.startsWith("SQLITE_")) {
      Object.defineProperty(error, "rainfallSqliteOperation", { value: operation, configurable: true });
    }
    throw error;
  }
}

export function sqliteFailureKind(error: unknown): SqliteFailureKind | undefined {
  if (!(error instanceof Error) || !("code" in error) || typeof error.code !== "string" || !error.code.startsWith("SQLITE_"))
    return undefined;
  const message = error.message.toLowerCase();
  if (message.includes("malformed json")) return "malformed-json";
  if (message.includes("no such table")) return "missing-table";
  if (message.includes("no such column") || message.includes("has no column named")) return "missing-column";
  if (message.includes("no such function")) return "missing-function";
  if (message.includes("syntax error")) return "sql-syntax";
  if (message.includes("wrong number of arguments")) return "function-arguments";
  return "sqlite-other";
}

export function sqliteFailureOperation(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("rainfallSqliteOperation" in error) || typeof error.rainfallSqliteOperation !== "string")
    return undefined;
  return /^[a-zA-Z0-9-]{1,80}$/u.test(error.rainfallSqliteOperation) ? error.rainfallSqliteOperation : undefined;
}
