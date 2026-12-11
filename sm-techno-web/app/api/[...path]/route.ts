import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable, Transform } from "node:stream";
const backendApiBaseUrl = process.env.BACKEND_API_BASE_URL?.replace(/\/$/, "");

const requestHeaderNames = [
  "accept",
  "accept-language",
  "authorization",
  "content-type",
  "range",
  "x-company-id",
] as const;

// Чтение не должно висеть на сервере дольше минуты. Записи (в том числе долгие: документы, импорт, выписки)
// без собственного тайм-аута: их ограничивает клиент, а отмена запроса браузером передаётся через signal.
const READ_TIMEOUT_MS = 60_000;

const hopByHopResponseHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

type RouteContext = {
  params: Promise<{ path: string[] }>;
};

function uploadTooLarge() {
  return Response.json({ detail: "Превышен допустимый размер запроса." }, {
    status: 413, headers: { "Cache-Control": "no-store" },
  });
}

async function streamNative(request: Request, target: URL, headers: Headers, maxBytes?: number): Promise<Response> {
  const announcedLength = request.headers.get("content-length");
  if (maxBytes !== undefined && announcedLength !== null && Number(announcedLength) > maxBytes) {
    void request.body?.cancel().catch(() => undefined);
    return uploadTooLarge();
  }

  return new Promise((resolve, reject) => {
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const body = request.body && Readable.fromWeb(request.body as import("node:stream/web").ReadableStream);
    const upstream = send(target, { method: request.method, headers: Object.fromEntries(headers), signal: request.signal }, (incoming) => {
      if (maxBytes !== undefined && body && !body.readableEnded) {
        body.destroy();
        upstream.end();
      }
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (!hopByHopResponseHeaders.has(name.toLowerCase()) && value !== undefined) {
          responseHeaders.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
      }
      responseHeaders.set("Cache-Control", "no-store");
      resolve(new Response(Readable.toWeb(incoming) as ReadableStream, { status: incoming.statusCode ?? 502, headers: responseHeaders }));
    });
    upstream.on("error", reject);
    upstream.on("close", () => body?.destroy());
    if (!body) {
      upstream.end();
      return;
    }
    body.on("error", (error) => upstream.destroy(error));
    if (maxBytes === undefined) {
      body.pipe(upstream);
      return;
    }
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > maxBytes) {
          callback(new Error("Request body exceeds upload limit"));
          return;
        }
        callback(null, chunk);
      },
    });
    limit.on("error", () => {
      resolve(uploadTooLarge());
      upstream.destroy();
    });
    body.on("close", () => {
      if (!body.readableEnded) limit.destroy();
    });
    body.pipe(limit).pipe(upstream);
  });
}

async function proxyRequest(request: Request, context: RouteContext) {
  if (!backendApiBaseUrl) {
    return Response.json(
      { detail: "Сервер приложения пока не настроен." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { path } = await context.params;
  const targetUrl = new URL(
    `/api/${path.map(encodeURIComponent).join("/")}`,
    `${backendApiBaseUrl}/`,
  );
  if (!targetUrl.pathname.startsWith("/api/") || path[0] === "_internal") {
    return Response.json({ detail: "Маршрут недоступен." }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  targetUrl.search = new URL(request.url).search;

  const headers = new Headers();
  for (const name of requestHeaderNames) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  try {
    const draftWorkbook = request.method === "POST" && path.length === 5
      && path[0] === "incoming-mail" && path[1] === "drafts" && path[3] === "excel"
      && (path[4] === "preview" || path[4] === "apply");
    if (draftWorkbook) {
      const token = request.headers.get("x-draft-preview-token");
      if (token && path[4] === "apply") headers.set("x-draft-preview-token", token);
      return await streamNative(request, targetUrl, headers, 1024 * 1024);
    }
    if (path[0] === "mail" && ["POST", "PUT", "DELETE", "PATCH"].includes(request.method)) {
      return await streamNative(request, targetUrl, headers, 16 * 1024);
    }
    const nativeShortcut = request.method === "POST" && path.length === 3 && path[0] === "shortcuts" && path[1] === "stock" && (path[2] === "intake" || path[2] === "resolve");
    if (nativeShortcut) return await streamNative(request, targetUrl, headers);
    const crmViewExport = request.method === "POST" && path.length === 2 && path[0] === "crm" && path[1] === "export";
    if (crmViewExport) return await streamNative(request, targetUrl, headers, 25 * 1024 * 1024);
    const supplyUpload = request.method === "POST" && path.length === 3 && (
      (path[0] === "requests" && ["handoff", "messages"].includes(path[2]))
      || (path[0] === "supply" && ["answer", "messages"].includes(path[2]))
    );
    if (supplyUpload) {
      const contentType = headers.get("content-type")?.split(";", 1)[0].toLowerCase();
      const formOverhead = 64 * 1024;
      const fileLimit = contentType === "multipart/form-data" ? 24 * 1024 * 1024 : 0;
      return await streamNative(request, targetUrl, headers, fileLimit + formOverhead);
    }
    const body = ["GET", "HEAD"].includes(request.method)
      ? undefined
      : await request.arrayBuffer();
    const isRead = ["GET", "HEAD", "OPTIONS"].includes(request.method);
    // Тайм-аут ждёт только заголовки ответа: после них тело (выгрузки, файлы) не обрывается.
    const timeout = new AbortController();
    const timer = isRead ? setTimeout(() => timeout.abort(), READ_TIMEOUT_MS) : undefined;
    const signal = isRead ? AbortSignal.any([request.signal, timeout.signal]) : request.signal;
    let backendResponse: Response;
    try {
      backendResponse = await fetch(targetUrl, {
        method: request.method,
        headers,
        body,
        cache: "no-store",
        redirect: "manual",
        signal,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }

    const responseHeaders = new Headers();
    for (const [name, value] of backendResponse.headers) {
      if (!hopByHopResponseHeaders.has(name.toLowerCase())) {
        responseHeaders.set(name, value);
      }
    }
    responseHeaders.set("Cache-Control", "no-store");

    return new Response(backendResponse.body, {
      status: backendResponse.status,
      headers: responseHeaders,
    });
  } catch {
    return Response.json(
      { detail: "Сервис временно недоступен. Повторите попытку." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = proxyRequest;
export const POST = proxyRequest;
export const PUT = proxyRequest;
export const PATCH = proxyRequest;
export const DELETE = proxyRequest;
export const OPTIONS = proxyRequest;
