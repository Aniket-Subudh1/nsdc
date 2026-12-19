"use client";

import useSWR, { type KeyedMutator, type SWRConfiguration, useSWRConfig } from "swr";

import { apiFetch } from "@/lib/client/api";
import { portalSwrFetcher } from "@/lib/client/swr";

export type ApiSwrKey = string | null | undefined | false;

/**
 * Builds a stable SWR key from a path + optional serializable query object.
 * Example: swrKey("/api/v1/candidates", { page: 1, search: "a" })
 */
export function swrKey(path: string, query?: Record<string, string | number | boolean | null | undefined>) {
  if (!query || Object.keys(query).length === 0) {
    return path;
  }

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") {
      continue;
    }

    params.set(key, String(value));
  }

  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

export function useApiSWR<T>(key: ApiSwrKey, config?: SWRConfiguration<T>) {
  return useSWR<T>(key || null, portalSwrFetcher<T>, config);
}

export type PagedList<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
};

const ALL_PAGES_SUFFIX = "#all";
const ALL_PAGES_PAGE_SIZE = 100;

/**
 * Loads every page of a paged list endpoint and returns them as one list.
 * Use for short lists that are counted, searched or filtered in the browser: with only the first
 * page loaded, those counts and filters silently miss everything beyond it.
 */
export async function fetchAllPages<T>(path: string): Promise<PagedList<T>> {
  const [basePath, queryString = ""] = path.split("?");
  const items: T[] = [];
  let page = 1;

  for (;;) {
    const params = new URLSearchParams(queryString);
    params.set("page", String(page));
    params.set("pageSize", String(ALL_PAGES_PAGE_SIZE));
    const result = await apiFetch<PagedList<T>>(`${basePath}?${params.toString()}`);
    items.push(...result.items);

    if (result.items.length === 0 || items.length >= result.total) {
      break;
    }
    page += 1;
  }

  return { items, page: 1, pageSize: Math.max(items.length, 1), total: items.length };
}

/** SWR key for a complete list; still starts with the API path, so prefix revalidation finds it. */
export function allPagesKey(path: string) {
  return `${path}${ALL_PAGES_SUFFIX}`;
}

/** Like useApiSWR, but the data is the complete list across every page. */
export function useAllPagesSWR<T>(path: ApiSwrKey, config?: SWRConfiguration<PagedList<T>>) {
  return useSWR<PagedList<T>>(
    path ? allPagesKey(path) : null,
    (key: string) => fetchAllPages<T>(key.slice(0, -ALL_PAGES_SUFFIX.length)),
    config,
  );
}

/**
 * Removes the query string a dashboard link opened this page with, once its filters are in
 * the page's state, so later filter changes are not contradicted by a stale address.
 */
export function clearLinkedFilterQuery() {
  if (typeof window !== "undefined" && window.location.search) {
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }
}

/** Imperative fetch that still goes through apiFetch (for mutations / one-offs). */
export async function apiMutate<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
  return apiFetch<T>(input, init);
}

export function usePortalMutate() {
  const { mutate } = useSWRConfig();

  return {
    mutate,
    /** Revalidate every cached key that starts with the given prefix (e.g. "/api/v1/candidates"). */
    async revalidatePrefix(prefix: string) {
      await mutate((key) => typeof key === "string" && key.startsWith(prefix), undefined, { revalidate: true });
    },
    async revalidateKeys(...keys: string[]) {
      await Promise.all(keys.map((key) => mutate(key)));
    },
  };
}

export type { KeyedMutator };
