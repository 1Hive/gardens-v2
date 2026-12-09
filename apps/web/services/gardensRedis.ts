import Redis from "ioredis";

let client: Redis | undefined;

export function gardensRedis() {
  const url = process.env.REDIS_URL;
  if (!url) return undefined;
  if (!client) {
    client = new Redis(url, {
      lazyConnect: true,
      connectTimeout: 2_000,
      commandTimeout: 3_000,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    client.on("error", (error: Error) =>
      console.warn("[Gardens Redis] Command connection error", error.name),
    );
  }
  if (client.status === "end") void client.connect().catch(() => {});
  return client;
}

export function gardensRedisKey(key: string) {
  const environment = process.env.VERCEL_ENV;
  const preview = process.env.VERCEL_GIT_COMMIT_REF ?? process.env.VERCEL_URL;
  const namespace =
    (process.env.GARDENS_REDIS_NAMESPACE === "" ?
      undefined
    : process.env.GARDENS_REDIS_NAMESPACE) ??
    (environment === "preview" && preview ?
      `preview:${preview}`
    : environment) ??
    "development";
  return `gardens:${namespace}:${key}`;
}
