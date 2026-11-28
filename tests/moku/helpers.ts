import type { AuthError, Session, User } from "@supabase/supabase-js";
import { vi } from "vitest";
import type { Comment, Post, Profile } from "@/components/moku/types";

export const TEST_ORIGIN = "https://moku.test";
export const USER_ID = "11111111-1111-4111-8111-111111111111";
export const PEER_ID = "22222222-2222-4222-8222-222222222222";
export const POST_ID = "33333333-3333-4333-8333-333333333333";
export const COMMENT_ID = "44444444-4444-4444-8444-444444444444";
export const SESSION_ID = "55555555-5555-4555-8555-555555555555";
export const THREAD_ID = "66666666-6666-4666-8666-666666666666";
export const KEY_ID = "77777777-7777-4777-8777-777777777777";
export const PEER_KEY_ID = "88888888-8888-4888-8888-888888888888";
export const CLIENT_ID = "99999999-9999-4999-8999-999999999999";
export const REQUEST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

export interface DbError {
  code?: string;
  message?: string;
}

export interface QueryResult<T = unknown> {
  data: T;
  error: DbError | null;
}

export interface ProfileRow {
  id: string;
  username: string;
  display_name: string;
  bio: string;
  study_tags: string[];
  avatar_path: string | null;
}

export interface QueryFilter {
  op: "eq" | "neq" | "is" | "not" | "in" | "or" | "gt" | "lt";
  args: unknown[];
}

export interface QueryCall {
  table: string;
  op: "select" | "insert" | "update" | "upsert" | "delete";
  payload?: unknown;
  upsertOptions?: unknown;
  selectColumns?: string;
  filters: QueryFilter[];
  orders: Array<{ column: string; options?: unknown }>;
  limitCount?: number;
  mode: "many" | "single" | "maybeSingle";
}

export interface RpcCall {
  name: string;
  args: Record<string, unknown>;
}

export function makeRequest(
  pathOrUrl: string,
  options: {
    method?: string;
    origin?: string | null;
    json?: unknown;
    body?: BodyInit;
    headers?: Record<string, string>;
  } = {},
): Request {
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : new URL(pathOrUrl, TEST_ORIGIN).toString();
  const headers = new Headers(options.headers);
  if (options.origin !== null && !headers.has("origin")) {
    headers.set("origin", options.origin ?? new URL(url).origin);
  }
  let body = options.body;
  if ("json" in options) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    body = JSON.stringify(options.json);
  }
  return new Request(url, {
    method: options.method ?? (body !== undefined ? "POST" : "GET"),
    headers,
    body,
  });
}

export function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: USER_ID,
    email: "member@moku.test",
    email_confirmed_at: "2026-11-27T10:00:00.000Z",
    is_anonymous: false,
    app_metadata: {},
    user_metadata: {},
    aud: "authenticated",
    created_at: "2026-11-27T09:00:00.000Z",
    ...overrides,
  };
}

export function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    access_token: "test-access-token",
    refresh_token: "test-refresh-token",
    expires_in: 3600,
    expires_at: 1_900_000_000,
    token_type: "bearer",
    user: makeUser(),
    ...overrides,
  };
}

export function makeAuthError(
  message: string,
  extra: { code?: string; status?: number } = {},
): AuthError {
  return {
    name: "AuthApiError",
    message,
    status: extra.status ?? 400,
    code: extra.code,
  } as AuthError;
}

export function makeProfileRow(
  overrides: Partial<ProfileRow> = {},
): ProfileRow {
  return {
    id: USER_ID,
    username: "moku_student",
    display_name: "Moku Student",
    bio: "Studying daily.",
    study_tags: ["Math", "Systems"],
    avatar_path: null,
    ...overrides,
  };
}

export function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: USER_ID,
    username: "moku_student",
    displayName: "Moku Student",
    bio: "Studying daily.",
    studyTags: ["Math", "Systems"],
    avatarUrl: null,
    ...overrides,
  };
}

export function makePost(overrides: Partial<Post> = {}): Post {
  return {
    id: POST_ID,
    kind: "post",
    author: makeProfile(),
    text: "Working through chapter four.",
    imageUrl: null,
    createdAt: "2026-11-27T12:00:00.000Z",
    istDate: null,
    studySeconds: null,
    studySessionCount: null,
    studyLabel: null,
    heartCount: 2,
    commentCount: 1,
    hearted: false,
    ...overrides,
  };
}

export function makeComment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: COMMENT_ID,
    author: makeProfile(),
    text: "Keep going!",
    createdAt: "2026-11-27T12:05:00.000Z",
    ...overrides,
  };
}

export interface QueryBuilder extends PromiseLike<QueryResult> {
  select: (columns?: string) => QueryBuilder;
  insert: (payload: unknown) => QueryBuilder;
  update: (payload: unknown) => QueryBuilder;
  upsert: (payload: unknown, options?: unknown) => QueryBuilder;
  delete: () => QueryBuilder;
  eq: (column: string, value: unknown) => QueryBuilder;
  neq: (column: string, value: unknown) => QueryBuilder;
  is: (column: string, value: unknown) => QueryBuilder;
  not: (column: string, operator: string, value: unknown) => QueryBuilder;
  in: (column: string, values: unknown[]) => QueryBuilder;
  or: (filter: string) => QueryBuilder;
  gt: (column: string, value: unknown) => QueryBuilder;
  lt: (column: string, value: unknown) => QueryBuilder;
  order: (column: string, options?: unknown) => QueryBuilder;
  limit: (count: number) => QueryBuilder;
  single: () => QueryBuilder;
  maybeSingle: () => QueryBuilder;
  overrideTypes: <T, O>() => QueryBuilder &
    PromiseLike<QueryResult<T>> & { readonly _options?: O };
}

export function createQueryBuilder(
  resolve: (call: QueryCall) => QueryResult | Promise<QueryResult>,
  table: string,
): QueryBuilder {
  const call: QueryCall = {
    table,
    op: "select",
    filters: [],
    orders: [],
    mode: "many",
  };

  const builder: QueryBuilder = {
    select(columns?: string) {
      call.selectColumns = columns;
      return builder;
    },
    insert(payload: unknown) {
      call.op = "insert";
      call.payload = payload;
      return builder;
    },
    update(payload: unknown) {
      call.op = "update";
      call.payload = payload;
      return builder;
    },
    upsert(payload: unknown, options?: unknown) {
      call.op = "upsert";
      call.payload = payload;
      call.upsertOptions = options;
      return builder;
    },
    delete() {
      call.op = "delete";
      return builder;
    },
    eq(column: string, value: unknown) {
      call.filters.push({ op: "eq", args: [column, value] });
      return builder;
    },
    neq(column: string, value: unknown) {
      call.filters.push({ op: "neq", args: [column, value] });
      return builder;
    },
    is(column: string, value: unknown) {
      call.filters.push({ op: "is", args: [column, value] });
      return builder;
    },
    not(column: string, operator: string, value: unknown) {
      call.filters.push({ op: "not", args: [column, operator, value] });
      return builder;
    },
    in(column: string, values: unknown[]) {
      call.filters.push({ op: "in", args: [column, values] });
      return builder;
    },
    or(filter: string) {
      call.filters.push({ op: "or", args: [filter] });
      return builder;
    },
    gt(column: string, value: unknown) {
      call.filters.push({ op: "gt", args: [column, value] });
      return builder;
    },
    lt(column: string, value: unknown) {
      call.filters.push({ op: "lt", args: [column, value] });
      return builder;
    },
    order(column: string, options?: unknown) {
      call.orders.push({ column, options });
      return builder;
    },
    limit(count: number) {
      call.limitCount = count;
      return builder;
    },
    single() {
      call.mode = "single";
      return builder;
    },
    maybeSingle() {
      call.mode = "maybeSingle";
      return builder;
    },
    overrideTypes<T>() {
      return builder as QueryBuilder & PromiseLike<QueryResult<T>>;
    },
    then(onfulfilled, onrejected) {
      return Promise.resolve(resolve(call)).then(onfulfilled, onrejected);
    },
  };

  return builder;
}

export function createMockStorageBucket() {
  return {
    upload: vi.fn(
      async (): Promise<{ data: { path: string } | null; error: DbError | null }> => ({
        data: { path: "mock.webp" },
        error: null,
      }),
    ),
    download: vi.fn(
      async (): Promise<{ data: Blob | null; error: DbError | null }> => ({
        data: null,
        error: null,
      }),
    ),
    remove: vi.fn(
      async (): Promise<{ data: unknown[] | null; error: DbError | null }> => ({
        data: [],
        error: null,
      }),
    ),
  };
}

export function createMockDb(options: {
  onFrom?: (call: QueryCall) => QueryResult | Promise<QueryResult>;
  onRpc?: (name: string, args: Record<string, unknown>) => QueryResult | Promise<QueryResult>;
} = {}) {
  const fromCalls: QueryCall[] = [];
  const rpcCalls: RpcCall[] = [];
  const bucket = createMockStorageBucket();

  const client = {
    from: vi.fn((table: string) =>
      createQueryBuilder(async (call) => {
        fromCalls.push(call);
        if (options.onFrom) return options.onFrom(call);
        return { data: null, error: null };
      }, table),
    ),
    rpc: vi.fn((name: string, args: Record<string, unknown> = {}) => {
      rpcCalls.push({ name, args });
      const exec = () =>
        options.onRpc
          ? Promise.resolve(options.onRpc(name, args))
          : Promise.resolve({ data: null, error: null });
      const rpcChain = {
        single: () => rpcChain,
        overrideTypes: <T>() => rpcChain as PromiseLike<QueryResult<T>>,
        then: <R1 = QueryResult, R2 = never>(
          onfulfilled?: ((value: QueryResult) => R1 | PromiseLike<R1>) | null,
          onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
        ) => exec().then(onfulfilled, onrejected),
      };
      return rpcChain;
    }),
    storage: {
      from: vi.fn(() => bucket),
    },
  };

  return { client, bucket, fromCalls, rpcCalls };
}

export function createMockAuthClient() {
  return {
    auth: {
      signUp: vi.fn(async () => ({
        data: { user: makeUser(), session: null as Session | null },
        error: null as AuthError | null,
      })),
      signInWithPassword: vi.fn(async () => ({
        data: { user: makeUser(), session: makeSession() },
        error: null as AuthError | null,
      })),
      signOut: vi.fn(async () => ({ error: null as AuthError | null })),
      verifyOtp: vi.fn(async () => ({
        data: { user: makeUser(), session: makeSession() },
        error: null as AuthError | null,
      })),
      resetPasswordForEmail: vi.fn(async () => ({
        data: {},
        error: null as AuthError | null,
      })),
      updateUser: vi.fn(async () => ({
        data: { user: makeUser() },
        error: null as AuthError | null,
      })),
      resend: vi.fn(async () => ({
        data: { user: null, session: null },
        error: null as AuthError | null,
      })),
      getUser: vi.fn(async () => ({
        data: { user: makeUser() as User | null },
        error: null as AuthError | null,
      })),
      getSession: vi.fn(async () => ({
        data: { session: makeSession() as Session | null },
        error: null as AuthError | null,
      })),
    },
  };
}

export async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
