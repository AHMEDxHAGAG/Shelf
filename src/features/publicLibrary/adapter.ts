import { openDB } from "idb";
import type { components } from "@/api/generated/schema";
import {
  accountRequest,
  bookId,
  catalog,
  coverSrc,
  guest,
  publicSpace,
  type PublicEdition,
} from "./libraryCatalog";
import { computeLiveElapsedSeconds, type StudySession } from "../study/format";

type S = components["schemas"];
const conflict = () =>
  Response.json(
    {
      error: {
        code: "stale_version",
        message: "Reading data changed. Reload and try again.",
        request_id: "library",
      },
    },
    { status: 409 },
  );
const missing = () => new Response(null, { status: 404 });
let connection: ReturnType<typeof openDB> | undefined;
const db = () =>
  (connection ??= openDB("shelf-public-guest", 1, {
    upgrade(db) {
      db.createObjectStore("reading");
    },
  }));
type RecordValue<T> = { version: number; data: T };
async function record<T>(
  key: string,
  user: string | null,
  signal: AbortSignal,
  initial: T,
) {
  const local = user ? null : await db();
  const current: RecordValue<T> = local
    ? await local.get("reading", key)
    : await accountRequest("reading/" + key, signal);
  const version = current?.version ?? 0;
  const data = current?.data ?? initial;
  async function save(next: T, result: unknown = next) {
    signal.throwIfAborted();
    if (local) {
      const tx = local.transaction("reading", "readwrite");
      if (((await tx.store.get(key))?.version ?? 0) !== version)
        return conflict();
      await tx.store.put({ version: version + 1, data: next }, key);
      await tx.done;
    } else
      await accountRequest("reading/" + key, signal, { version, data: next });
    return result === null
      ? new Response(null, { status: 204 })
      : Response.json(result);
  }

  return { data, save, version: String(version), next: String(version + 1) };
}
export function chapters(b: PublicEdition) {
  return b.chapters.map((c, i) => {
    const start =
      typeof c.page === "number" && Number.isInteger(c.page) && c.page >= 1
        ? c.page
        : null;
    const nextPage =
      start !== null
        ? b.chapters
            .slice(i + 1)
            .find(
              (entry) =>
                typeof entry.page === "number" &&
                Number.isInteger(entry.page) &&
                entry.page >= 1,
            )?.page
        : undefined;
    const end =
      start !== null
        ? nextPage != null
          ? Math.max(start, nextPage - 1)
          : (b.pages ?? start)
        : null;
    return {
      id: bookId(b) + "-" + i,
      title: c.title,
      position: i,
      ...(start !== null ? { start_page: start } : {}),
      ...(end !== null ? { end_page: end } : {}),
    };
  });
}
function card(
  b: PublicEdition,
  progress: Record<string, S["Mine"]>,
  version: string,
) {
  const id = bookId(b);
  return {
    id,
    title: b.title,
    author: b.author,
    tags: [b.subject],
    cover: { id, public_url: coverSrc(b) },
    version,
    readers: progress[id] ? [progress[id]] : [],
    has_chapters: b.chapters.length > 0,
  };
}

async function study(
  request: Request,
  user: string | null,
  signal: AbortSignal,
) {
  const state = await record("study", user, signal, {
    sessions: [] as StudySession[],
  });
  const { sessions } = state.data;
  const active = sessions.find(
    (s) => s.status === "running" || s.status === "paused",
  );
  const path = new URL(request.url).pathname.split("/");
  const now = new Date().toISOString();
  if (request.method === "GET")
    return Response.json(
      path.at(-1) === "active"
        ? { session: active ?? null, share_study_time: false }
        : { sessions: sessions.filter((s) => s.status === "completed") },
    );
  if (request.method === "DELETE")
    return state.save(
      { sessions: sessions.filter((s) => s.id !== path.at(-1)) },
      null,
    );
  if (path.at(-1) === "sessions") {
    if (active) return conflict();
    const session: StudySession = {
      ...(await request.json()),
      user_id: user ?? guest.id,
      id: crypto.randomUUID(),
      started_at: now,
      last_resumed_at: now,
      accumulated_seconds: 0,
      elapsed_seconds: 0,
      status: "running",
    };
    return state.save({ sessions: [session, ...sessions] }, session);
  }
  if (!active || active.id !== path.at(-2)) return missing();
  active.elapsed_seconds = active.accumulated_seconds =
    computeLiveElapsedSeconds(active);
  active.status =
    path.at(-1) === "finish"
      ? "completed"
      : path.at(-1) === "pause"
        ? "paused"
        : "running";
  active.last_resumed_at = active.status === "running" ? now : null;
  if (active.status === "completed")
    Object.assign(active, { finished_at: now });
  return state.save({ sessions }, active);
}

// Translate only the reserved non-UUID space. No private API fallback.
export async function libraryRequest(
  request: Request,
  user: string | null,
  sessionSignal: AbortSignal,
) {
  const signal = AbortSignal.any([request.signal, sessionSignal]);
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/v1/library-study/"))
    return study(request, user, signal);
  const path = url.pathname.split("/").slice(5);
  const [resource, id, action, editionId, kind, sub] = path;
  const uid = user ?? guest.id;
  const get = request.method === "GET";
  if (resource === "members")
    return Response.json([publicSpace({ ...guest, id: uid }).my_membership]);
  if (resource === "collections") return Response.json([]);
  if (resource === "activity") return Response.json({ items: [] });
  const library = await catalog();
  const version = String(library.version);
  const progress = () =>
    record<Record<string, S["Mine"]>>("all-progress", user, signal, {});
  if (resource === "shelf" && get) {
    const { data } = await progress();
    return Response.json({
      revision: version,
      books: library.catalog.map((b) => card(b, data, version)),
    });
  }
  if (resource !== "books" || !id) return missing();
  const b = library.catalog.find((item) => bookId(item) === id);
  if (!b) return missing();
  const edition = {
    id,
    version,
    label: b.publisher ?? b.format.toUpperCase(),
    isbn13: b.isbn ?? null,
    ol_edition_id: null,
    pages: b.pages ?? (b.chapters.length || 1),
    toc_source: "manual",
    total: b.chapters.length,
  };
  if (!action && get)
    return Response.json({
      ...card(b, (await progress()).data, version),
      description: [b.description, b.attribution, b.license, b.sourceUrl]
        .filter(Boolean)
        .join("\n\n"),
      ol_work_id: null,
      editions: [edition],
    });
  if (action === "reviews" && get)
    return Response.json({
      reviews: [],
      rating_count: 0,
      mine: null,
      average_rating: null,
    });
  if (action === "discussions" && get)
    return Response.json({
      notes: [],
      comments: [],
      comment_counts: {},
      chapters: [],
    });
  if (action === "whiteboard") {
    const state = await record(id + "-board", user, signal, {
      elements: [] as S["PrivateBoardElement"][],
    });
    if (get) return Response.json({ ...state.data, revision: state.version });
    const body = await request.json();
    if (body.revision !== state.version) return conflict();
    const items = new Map(state.data.elements.map((e) => [e.id, e]));
    for (const el of body.elements)
      el.isDeleted ? items.delete(el.id) : items.set(el.id, el);
    return state.save(
      { elements: [...items.values()] },
      { revision: state.next },
    );
  }
  if (action === "editions" && editionId === id) {
    if (!kind && get)
      return Response.json({ ...edition, chapters: chapters(b) });
    if (kind === "pdf") {
      if (sub === "annotations") {
        const state = await record<S["PDFAnnotations"]>(
          id + "-marks",
          user,
          signal,
          { version: "0", pdf_id: id, bookmarks: [], pages: {} },
        );
        if (get) return Response.json(state.data);
        const body: S["PutPDFAnnotationsInput"] = await request.json();
        if (body.pdf_id !== id || body.version !== state.version)
          return conflict();
        return state.save({
          pdf_id: id,
          version: state.next,
          bookmarks: body.bookmarks ?? state.data.bookmarks,
          pages: body.partial
            ? { ...state.data.pages, ...body.pages }
            : body.pages,
        });
      }
      const pos = await record(id + "-position", user, signal, { page: 0 });
      if (sub === "position" && !get) {
        const body = await request.json();
        if ((body.previous_page ?? 0) !== pos.data.page) return conflict();
        return pos.save({ page: body.page }, null);
      }
      if (!sub && get)
        return Response.json({
          id,
          edition_id: id,
          original_filename: b.title + "." + b.format,
          byte_size: b.size ?? 1,
          page_count: Math.max(edition.pages, pos.data.page),
          printed_page_offset: 0,
          sha256: "",
          uploaded_by: "publisher",
          max_chunk_bytes: 262144,
          positions: pos.data.page
            ? [{ user_id: uid, page: pos.data.page }]
            : [],
        });
      return missing();
    }
  }
  if (action === "progress" || kind === "progress" || kind === "chapters") {
    const state = await progress();
    const mine = state.data[id];
    if (get)
      return Response.json({ mine: mine ?? null, readers: mine ? [mine] : [] });
    if (request.method === "DELETE") {
      delete state.data[id];
      return state.save(state.data, null);
    }
    const body = await request.json();
    if (body.version !== (mine?.version ?? "0")) return conflict();
    const list = chapters(b);
    let checked = new Set(mine?.checked_chapter_ids);
    let page = mine?.current_page;
    if (kind === "chapters" && sub) {
      body.checked ? checked.add(sub) : checked.delete(sub);
      page = undefined;
    }
    if (
      body.mode === "current" ||
      body.mode === "reset" ||
      body.mode === "finished"
    ) {
      const count =
        body.mode === "finished"
          ? list.length
          : body.mode === "reset"
            ? 0
            : list.findIndex((c) => c.id === body.chapter_id);
      checked = new Set(list.slice(0, count).map((c) => c.id));
      page = undefined;
    }
    if (body.mode === "page") page = body.page ?? undefined;
    const current = list.find((c) => !checked.has(c.id));
    const fraction =
      current &&
      page &&
      current.start_page != null &&
      current.end_page != null
        ? Math.max(
            0,
            Math.min(
              1,
              (page - current.start_page) /
                (current.end_page - current.start_page + 1),
            ),
          )
        : 0;
    const total = list.length;
    const percent =
      total > 0
        ? Math.floor((100 * (checked.size + fraction)) / total)
        : body.status === "finished" || body.mode === "finished"
          ? 100
          : page
            ? Math.min(100, Math.floor((100 * page) / Math.max(1, edition.pages)))
            : 0;
    const status: S["ReadingStatus"] =
      body.status ??
      (body.mode === "finished" || (total > 0 && !current)
        ? "finished"
        : "reading");
    const updated: S["Mine"] = {
      user_id: uid,
      edition_id: id,
      version: String(Number(mine?.version ?? 0) + 1),
      status,
      done: checked.size,
      total,
      checked_chapter_ids: [...checked],
      percent,
      current_page: page,
      current_chapter_id: current?.id,
      current_chapter_title: current?.title,
      current_chapter_position: current?.position,
    };
    state.data[id] = updated;
    return state.save(state.data, updated);
  }
  return missing();
}
